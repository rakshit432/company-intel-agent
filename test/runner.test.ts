import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPool, migrate } from '../src/db/pool.js';
import { Store } from '../src/db/store.js';
import { QuotaError, type Judge } from '../src/judge/gemini.js';
import { Runner } from '../src/pipeline/runner.js';
import type { CompanySheet } from '../src/sheets/client.js';
import { ALL_COLUMNS, parseRows, type CellWrite } from '../src/sheets/columns.js';
import type { Collector } from '../src/signals/collect.js';
import type { Signal, Verdict } from '../src/types.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/company_intel_test';

class FakeSheet implements CompanySheet {
  writes: CellWrite[][] = [];
  failReads = 0;
  constructor(public values: string[][]) {}
  async read() {
    if (this.failReads-- > 0) throw new Error('Google Sheets 503: down');
    return parseRows(this.values);
  }
  async write(cells: CellWrite[]) {
    if (cells.length) this.writes.push(cells);
    for (const c of cells) (this.values[c.row - 1] ??= [])[ALL_COLUMNS.indexOf(c.column)] = c.value;
  }
  cell(row: number, column: (typeof ALL_COLUMNS)[number]) {
    return this.values[row - 1]?.[ALL_COLUMNS.indexOf(column)] ?? '';
  }
}

const signal: Signal = { kind: 'website', status: 'ok', facts: [{ id: 'website-1', text: 'We train models', url: 'https://x' }] };
const verdict: Verdict = {
  fit: 'possible_fit', confidence: 0.5, modelConfidence: 0.6, reasoning: 'because', criteria: [],
  evidence: [{ factId: 'website-1', quote: 'We train models', why: 'need', direction: 'for', url: 'https://x', source: 'website' }],
  followUpQuestion: 'Who labels your data?', adjustments: [], model: 'm',
};

let pool: pg.Pool;
let store: Store;
let collected: string[];
let judged: string[];
let signalsFor: (name: string) => Signal[];
let judgeFor: (name: string) => Verdict | Promise<Verdict>;

const collector: Collector = {
  async collect(company, known, save) {
    if (known.length > 0) return known;
    collected.push(company.name);
    const signals = signalsFor(company.name);
    for (const s of signals) await save(s);
    return signals;
  },
  async close() {},
};
const judge: Judge = {
  async judge(company) {
    judged.push(company.name);
    return judgeFor(company.name);
  },
};
const makeRunner = (sheet: CompanySheet) =>
  new Runner(store, sheet, collector, judge, { maxPerRun: 10, refreshDays: 7, signalTtlHours: 24 });
const run = async (sheet: CompanySheet, force = false) => {
  const runner = makeRunner(sheet);
  const id = await runner.start('manual', force);
  await runner.idle();
  return store.run(id!);
};
const count = async (table: string) => (await pool.query(`select count(*) from ${table}`)).rows[0].count;
const header = () => [...ALL_COLUMNS] as string[];

beforeAll(async () => {
  pool = createPool({ DATABASE_URL, DATABASE_SSL: 'off' });
  await migrate(pool);
  await migrate(pool); // running it again on every boot must be harmless
  store = new Store(pool);
});
afterAll(() => pool.end());
beforeEach(async () => {
  await pool.query('truncate companies, runs restart identity cascade');
  collected = [];
  judged = [];
  signalsFor = () => [signal];
  judgeFor = () => verdict;
});

describe('Runner', () => {
  it('turns a new row into a verdict in the database and the sheet', async () => {
    const sheet = new FakeSheet([header(), ['Acme', 'acme.com']]);
    expect(await run(sheet)).toMatchObject({ status: 'completed', rows_seen: 1, judged: 1, rows_synced: 1 });
    expect(sheet.cell(2, 'Status')).toBe('Done');
    expect(sheet.cell(2, 'Fit')).toBe('Possible fit');
    expect(sheet.cell(2, 'Evidence')).toContain('"We train models" (website: https://x)');
    expect(sheet.writes[0]).toEqual([{ row: 2, column: 'Status', value: 'Working' }]);
    expect(await count('verdicts')).toBe(1);
  });

  it('does nothing on a rerun, then picks up a row added later', async () => {
    const sheet = new FakeSheet([header(), ['Acme', 'acme.com'], ['Acme duplicate', 'https://www.acme.com/']]);
    await run(sheet);
    const writes = sheet.writes.length;
    await run(sheet);
    expect(sheet.writes).toHaveLength(writes);
    expect(judged).toEqual(['Acme']);
    expect(sheet.cell(3, 'Fit')).toBe('Possible fit');

    sheet.values.push(['Beta', 'beta.com']);
    await run(sheet);
    expect(judged).toEqual(['Acme', 'Beta']);
    expect([await count('companies'), await count('verdicts'), await count('signals')]).toEqual([2, 2, 2]);
  });

  it('keeps going when one company fails', async () => {
    const sheet = new FakeSheet([header(), ['Bad', 'bad.com'], ['Good', 'good.com']]);
    judgeFor = (name) => {
      if (name === 'Bad') throw new Error('boom');
      return verdict;
    };
    expect(await run(sheet)).toMatchObject({ status: 'completed', judged: 1, retrying: 1 });
    expect(sheet.cell(2, 'Status')).toBe('Retrying: boom');
    expect(sheet.cell(3, 'Status')).toBe('Done');
  });

  it('after a quota error keeps collecting, stops calling the LLM, and later reuses the signals', async () => {
    const sheet = new FakeSheet([header(), ['A', 'a.com'], ['B', 'b.com']]);
    judgeFor = () => {
      throw new QuotaError('LLM free quota used up');
    };
    expect(await run(sheet)).toMatchObject({ status: 'completed', judged: 0, retrying: 2 });
    expect(judged).toEqual(['A']);
    expect(collected).toEqual(['A', 'B']);

    judgeFor = () => verdict;
    await run(sheet);
    expect(judged).toEqual(['A']); // still backing off
    await pool.query('update companies set next_attempt_at = now()');
    expect(await run(sheet)).toMatchObject({ judged: 2 });
    expect(collected).toEqual(['A', 'B']);
  });

  it('gives an unreachable company two retries, then says there is no evidence', async () => {
    const sheet = new FakeSheet([header(), ['Gone', 'gone.com']]);
    signalsFor = () => [{ kind: 'website', status: 'error', facts: [], note: 'ERR_NAME_NOT_RESOLVED' }];
    for (let i = 0; i < 3; i++) {
      await run(sheet);
      await pool.query('update companies set next_attempt_at = now()');
    }
    expect(judged).toEqual([]);
    expect(sheet.cell(2, 'Fit')).toBe('Not enough evidence');
    expect(sheet.cell(2, 'Confidence')).toBe('0%');
  });

  it('writes to the right row when the sheet is re-sorted during a run', async () => {
    const sheet = new FakeSheet([header(), ['Acme', 'acme.com'], ['Zed', 'zed.com']]);
    judgeFor = (name) => {
      if (name === 'Acme') sheet.values = [sheet.values[0]!, sheet.values[2]!, sheet.values[1]!];
      return { ...verdict, reasoning: name };
    };
    await run(sheet);
    expect([sheet.cell(2, 'Reasoning'), sheet.cell(3, 'Reasoning')]).toEqual(['Zed', 'Acme']);
  });

  it('records a failed run when the sheet is down, and the next run recovers', async () => {
    const sheet = new FakeSheet([header(), ['Acme', 'acme.com']]);
    sheet.failReads = 1;
    expect(await run(sheet)).toMatchObject({ status: 'failed', error: 'Google Sheets 503: down' });
    expect(await run(sheet)).toMatchObject({ status: 'completed', judged: 1 });
  });

  it('allows one run at a time and takes over from a dead one', async () => {
    const dead = await store.startRun('schedule');
    expect(await store.startRun('manual')).toBeNull();
    await pool.query(`update runs set heartbeat_at = now() - interval '10 minutes' where id = $1`, [dead]);
    expect(await store.startRun('manual')).not.toBeNull();
    expect((await store.run(dead!)).status).toBe('abandoned');
  });

  it('looks at the sheet again when asked during a run', async () => {
    const sheet = new FakeSheet([header(), ['Acme', 'acme.com']]);
    const runner = makeRunner(sheet);
    // Hold the first run open until the second request has been made.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    judgeFor = async () => {
      await held;
      return verdict;
    };
    await runner.start('manual');
    await expect.poll(() => judged).toEqual(['Acme']);
    sheet.values.push(['Late', 'late.com']);
    expect(await runner.start('manual')).toBeNull();
    release();
    await runner.idle();
    await expect.poll(async () => (await store.recentRuns()).map((r) => r.status)).toEqual(['completed', 'completed']);
    expect(judged).toEqual(['Acme', 'Late']);
  });

  it('re-judges after the refresh window, or when forced', async () => {
    const sheet = new FakeSheet([header(), ['Acme', 'acme.com']]);
    await run(sheet);
    await pool.query(`update companies set last_judged_at = now() - interval '8 days'`);
    await run(sheet);
    await run(sheet, true);
    expect(judged).toHaveLength(3);
    expect(await count('verdicts')).toBe(1);
  });
});
