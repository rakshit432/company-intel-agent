import { describe, expect, it } from 'vitest';
import type { CompanyState } from '../src/db/store.js';
import { columnLetter, GoogleCompanySheet, parseServiceAccount } from '../src/sheets/client.js';
import { ALL_COLUMNS, diffRows, parseRows } from '../src/sheets/columns.js';

const pending: CompanyState = {
  id: 1, key: 'acme.com', name: 'Acme', website: 'https://acme.com/',
  status: 'pending', lastError: null, lastJudgedAt: null, verdict: null,
};

describe('parseRows', () => {
  it('finds columns by name, in any order, and skips blank rows', () => {
    const rows = parseRows([['Notes', 'website', 'COMPANY'], ['hi', 'acme.com', 'Acme'], [], ['', '', 'No Site Inc']]);
    expect(rows.map((r) => [r.row, r.key])).toEqual([[2, 'acme.com'], [4, 'name:no site inc']]);
  });
  it('uses the domain when only a website is given', () => {
    expect(parseRows([['Company', 'Website'], ['', 'acme.com']])[0]?.name).toBe('acme.com');
  });
});

describe('diffRows', () => {
  it('writes nothing when the sheet already matches', () => {
    const rows = parseRows([[...ALL_COLUMNS], ['Acme', 'acme.com', 'Queued']]);
    expect(diffRows(rows, [pending])).toEqual([]);
  });
  it('fills every row of a company listed twice', () => {
    const rows = parseRows([[...ALL_COLUMNS], ['Acme', 'acme.com'], ['Acme again', 'www.acme.com']]);
    expect(diffRows(rows, [pending]).map((w) => w.row)).toEqual([2, 3]);
  });
});

describe('GoogleCompanySheet', () => {
  function fake(values: string[][], failures: number[] = []) {
    const calls: { method: string; url: string; body: any; auth: string }[] = [];
    const sheet = new GoogleCompanySheet('sheet1', "Bob's tab", async () => 'tok', async (url, init: any) => {
      calls.push({ method: init.method, url, body: init.body && JSON.parse(init.body), auth: init.headers.authorization });
      const status = failures.shift();
      if (status) return Response.json({ error: { message: 'nope' } }, { status });
      return Response.json(init.method === 'GET' ? { values } : {});
    });
    return { sheet, calls };
  }

  it('adds missing result headers after the existing ones', async () => {
    const { sheet, calls } = fake([['Company', 'Website'], ['Acme', 'acme.com']]);
    expect(await sheet.read()).toHaveLength(1);
    expect(calls[1]?.body.data[0].range).toBe("'Bob''s tab'!C1");
    await sheet.write([{ row: 2, column: 'Fit', value: '=1+1' }]);
    expect(calls[2]?.body).toEqual({ valueInputOption: 'RAW', data: [{ range: "'Bob''s tab'!D2", values: [['=1+1']] }] });
    expect(calls[2]?.auth).toBe('Bearer tok');
  });

  it('retries a server error, and reports a permission error at once', async () => {
    const flaky = fake([[...ALL_COLUMNS]], [503]);
    await expect(flaky.sheet.read()).resolves.toEqual([]);
    const denied = fake([], [403]);
    await expect(denied.sheet.read()).rejects.toThrow('Google Sheets 403: nope');
    expect(denied.calls).toHaveLength(1);
  });
});

it('reads a service account as JSON or base64 and never echoes a bad one', () => {
  const json = JSON.stringify({ client_email: 'a@b', private_key: 'k' });
  expect(parseServiceAccount(json).client_email).toBe('a@b');
  expect(parseServiceAccount(Buffer.from(json).toString('base64')).private_key).toBe('k');
  expect(() => parseServiceAccount('{"private_key": "SECRET')).toThrow(/^(?!.*SECRET)/);
});

it('converts column numbers to letters', () => {
  expect([0, 25, 26, 51, 52].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA']);
});
