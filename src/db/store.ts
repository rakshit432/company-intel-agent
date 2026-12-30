import type pg from 'pg';
import type { Company, Signal, Verdict } from '../types.js';

export type Trigger = 'startup' | 'schedule' | 'manual' | 'github';

export interface RunCounts {
  rowsSeen: number;
  judged: number;
  retrying: number;
  rowsSynced: number;
}

export interface CompanyState extends Company {
  status: 'pending' | 'working' | 'done' | 'retrying';
  lastError: string | null;
  lastJudgedAt: Date | null;
  verdict: Verdict | null;
}

const HEARTBEAT_TIMEOUT = '4 minutes';

// Waits between attempts for a company that keeps failing.
const BACKOFF_MINUTES = [5, 15, 60, 360, 1440];

const VERDICT_JSON = `case when v.company_id is null then null else jsonb_build_object(
  'fit', v.fit, 'confidence', v.confidence, 'modelConfidence', v.model_confidence,
  'reasoning', v.reasoning, 'criteria', v.criteria, 'evidence', v.evidence,
  'followUpQuestion', v.follow_up_question, 'adjustments', v.adjustments, 'model', v.model) end`;

export class Store {
  constructor(private readonly pool: pg.Pool) {}

  /** Returns the new run id, or null when another run is already going. */
  async startRun(trigger: Trigger): Promise<number | null> {
    // A run whose process died (free hosts sleep and restart) stops sending heartbeats.
    await this.pool.query(
      `update runs set status = 'abandoned', finished_at = now(), error = 'process stopped mid-run'
       where status = 'running' and heartbeat_at < now() - $1::interval`,
      [HEARTBEAT_TIMEOUT],
    );
    const { rows } = await this.pool.query(
      `insert into runs (trigger) values ($1)
       on conflict (status) where status = 'running' do nothing returning id`,
      [trigger],
    );
    return rows[0]?.id ?? null;
  }

  async heartbeat(runId: number): Promise<void> {
    await this.pool.query(`update runs set heartbeat_at = now() where id = $1`, [runId]);
  }

  async finishRun(runId: number, counts: RunCounts, error?: string): Promise<void> {
    await this.pool.query(
      `update runs set status = $2, finished_at = now(), rows_seen = $3, judged = $4,
         retrying = $5, rows_synced = $6, error = $7 where id = $1`,
      [
        runId,
        error ? 'failed' : 'completed',
        counts.rowsSeen,
        counts.judged,
        counts.retrying,
        counts.rowsSynced,
        error ?? null,
      ],
    );
  }

  /** Called on shutdown, so the next process does not have to wait for the heartbeat to expire. */
  async abandonRun(runId: number): Promise<void> {
    await this.pool.query(
      `update runs set status = 'abandoned', finished_at = now(), error = 'server shut down'
       where id = $1 and status = 'running'`,
      [runId],
    );
  }

  async upsertCompanies(rows: { key: string; name: string; website: string | null }[]): Promise<void> {
    for (const r of rows) {
      await this.pool.query(
        `insert into companies (key, name, website) values ($1, $2, $3)
         on conflict (key) do update set name = excluded.name, website = excluded.website
         where (companies.name, companies.website) is distinct from (excluded.name, excluded.website)`,
        [r.key, r.name, r.website],
      );
    }
  }

  /** Companies that are in the sheet and need work: new, failed and past their backoff, or stale. */
  async dueCompanies(keys: string[], opts: { refreshDays: number; force: boolean; limit: number }) {
    const { rows } = await this.pool.query<Company & { attempts: number }>(
      `select id, key, name, website, attempts from companies
       where key = any($1) and (
         $2 or (
           next_attempt_at <= now()
           and (status <> 'done' or last_judged_at < now() - make_interval(days => $3))
         )
       )
       -- never judged first, then whatever has waited longest
       order by last_judged_at asc nulls first, next_attempt_at, id limit $4`,
      [keys, opts.force, Math.ceil(opts.refreshDays), opts.limit],
    );
    return rows;
  }

  async markWorking(id: number): Promise<void> {
    await this.pool.query(`update companies set status = 'working' where id = $1`, [id]);
  }

  async markRetrying(id: number, error: string): Promise<void> {
    await this.pool.query(
      `update companies set status = 'retrying', last_error = $2, attempts = attempts + 1,
         next_attempt_at = now() + make_interval(mins => ($3::int[])[least(attempts + 1, $4)])
       where id = $1`,
      [id, error.slice(0, 500), BACKOFF_MINUTES, BACKOFF_MINUTES.length],
    );
  }

  async freshSignals(companyId: number, ttlHours: number): Promise<Signal[]> {
    const { rows } = await this.pool.query(
      `select kind, status, note, facts from signals
       where company_id = $1 and status in ('ok', 'empty')
         and fetched_at > now() - make_interval(secs => $2)`,
      [companyId, ttlHours * 3600],
    );
    return rows.map((r) => ({ ...r, note: r.note ?? undefined }));
  }

  async saveSignal(companyId: number, s: Signal): Promise<void> {
    await this.pool.query(
      `insert into signals (company_id, kind, status, note, facts) values ($1, $2, $3, $4, $5)
       on conflict (company_id, kind) do update set status = excluded.status,
         note = excluded.note, facts = excluded.facts, fetched_at = now()`,
      [companyId, s.kind, s.status, s.note ?? null, JSON.stringify(s.facts)],
    );
  }

  async saveVerdict(companyId: number, v: Verdict): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(
        `insert into verdicts (company_id, fit, confidence, model_confidence, reasoning, criteria,
           evidence, follow_up_question, adjustments, model)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         on conflict (company_id) do update set fit = excluded.fit, confidence = excluded.confidence,
           model_confidence = excluded.model_confidence, reasoning = excluded.reasoning,
           criteria = excluded.criteria, evidence = excluded.evidence,
           follow_up_question = excluded.follow_up_question, adjustments = excluded.adjustments,
           model = excluded.model, created_at = now()`,
        [
          companyId,
          v.fit,
          v.confidence,
          v.modelConfidence,
          v.reasoning,
          JSON.stringify(v.criteria),
          JSON.stringify(v.evidence),
          v.followUpQuestion,
          JSON.stringify(v.adjustments),
          v.model,
        ],
      );
      await client.query(
        `update companies set status = 'done', last_error = null, attempts = 0,
           last_judged_at = now(), next_attempt_at = now() where id = $1`,
        [companyId],
      );
      await client.query('commit');
    } catch (err) {
      await client.query('rollback');
      throw err;
    } finally {
      client.release();
    }
  }

  async companyStates(keys?: string[]): Promise<CompanyState[]> {
    const { rows } = await this.pool.query(
      `select c.id, c.key, c.name, c.website, c.status, c.last_error as "lastError",
              c.last_judged_at as "lastJudgedAt", ${VERDICT_JSON} as verdict
       from companies c left join verdicts v on v.company_id = c.id
       where $1::text[] is null or c.key = any($1)
       order by c.id desc limit 500`,
      [keys ?? null],
    );
    return rows;
  }

  async companyDetail(id: number) {
    const { rows } = await this.pool.query(
      `select c.id, c.key, c.name, c.website, c.status, c.last_error as "lastError",
              c.last_judged_at as "lastJudgedAt", ${VERDICT_JSON} as verdict,
              coalesce((select jsonb_agg(jsonb_build_object('kind', s.kind, 'status', s.status,
                'note', s.note, 'facts', s.facts, 'fetchedAt', s.fetched_at) order by s.kind)
                from signals s where s.company_id = c.id), '[]') as signals
       from companies c left join verdicts v on v.company_id = c.id where c.id = $1`,
      [id],
    );
    return rows[0] ?? null;
  }

  async recentRuns(limit = 20) {
    const { rows } = await this.pool.query(`select * from runs order by id desc limit $1`, [limit]);
    return rows;
  }

  async run(id: number) {
    const { rows } = await this.pool.query(`select * from runs where id = $1`, [id]);
    return rows[0] ?? null;
  }

  async ping(): Promise<void> {
    await this.pool.query('select 1');
  }
}
