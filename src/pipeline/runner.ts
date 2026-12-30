import type { RunCounts, Store, Trigger } from '../db/store.js';
import { QuotaError, type Judge } from '../judge/gemini.js';
import type { CompanySheet } from '../sheets/client.js';
import { diffRows, type SheetRow } from '../sheets/columns.js';
import type { Collector } from '../signals/collect.js';
import type { Company, Signal, Verdict } from '../types.js';

export interface RunnerOptions {
  maxPerRun: number;
  refreshDays: number;
  signalTtlHours: number;
}

const HEARTBEAT_MS = 30_000;

export class Runner {
  private current: { id: number; done: Promise<void> } | null = null;
  private runAgain = false;

  constructor(
    private readonly store: Store,
    private readonly sheet: CompanySheet,
    private readonly collector: Collector,
    private readonly judge: Judge,
    private readonly options: RunnerOptions,
  ) {}

  /** Starts a run in the background. Returns its id, or null if one is already going. */
  async start(trigger: Trigger, force = false): Promise<number | null> {
    const id = await this.store.startRun(trigger);
    if (id === null) {
      // The current run read the sheet before this request, so look once more when it ends.
      if (trigger !== 'schedule' && this.current) this.runAgain = true;
      return null;
    }
    const done = this.execute(id, force).finally(() => {
      this.current = null;
      if (this.runAgain) {
        this.runAgain = false;
        void this.start(trigger).catch((err) => console.error('follow-up run failed to start:', err));
      }
    });
    this.current = { id, done };
    return id;
  }

  async idle(): Promise<void> {
    while (this.current) await this.current.done;
  }

  async shutdown(): Promise<void> {
    if (this.current) await this.store.abandonRun(this.current.id);
    await this.collector.close();
  }

  private async execute(runId: number, force: boolean): Promise<void> {
    const counts: RunCounts = { rowsSeen: 0, judged: 0, retrying: 0, rowsSynced: 0 };
    const beat = setInterval(() => void this.store.heartbeat(runId).catch(() => {}), HEARTBEAT_MS);
    const synced = new Set<number>();
    let error: string | undefined;
    try {
      const rows = await this.sheet.read();
      counts.rowsSeen = rows.length;
      const keys = [...new Set(rows.map((r) => r.key))];
      await this.store.upsertCompanies(uniqueByKey(rows));
      const due = await this.store.dueCompanies(keys, {
        refreshDays: this.options.refreshDays,
        force,
        limit: this.options.maxPerRun,
      });
      console.log(`run ${runId}: ${rows.length} rows, ${due.length} due`);

      let quota: string | null = null;
      for (const company of due) {
        await this.store.markWorking(company.id);
        await this.trySync(synced);
        try {
          const signals = await this.collect(company, force);
          if (quota) throw new QuotaError(quota);
          await this.store.saveVerdict(company.id, await this.decide(company, signals));
          counts.judged++;
        } catch (err) {
          // One company failing is recorded on that company. The rest of the run goes on.
          const message = err instanceof Error ? err.message : String(err);
          if (err instanceof QuotaError) quota = message;
          console.warn(`run ${runId}: ${company.name}: ${message}`);
          await this.store.markRetrying(company.id, message);
          counts.retrying++;
        }
      }
      await this.sync(synced);
      counts.rowsSynced = synced.size;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      console.error(`run ${runId} failed:`, error);
    } finally {
      clearInterval(beat);
      await this.collector.close().catch(() => {});
      await this.store
        .finishRun(runId, counts, error)
        .catch((err) => console.error(`run ${runId}: could not record the result:`, err.message));
    }
  }

  private async collect(company: Company, force: boolean): Promise<Signal[]> {
    // After an LLM failure the signals are still good, so a retry goes straight to judging.
    const known = force ? [] : await this.store.freshSignals(company.id, this.options.signalTtlHours);
    return this.collector.collect(company, known, (s) => this.store.saveSignal(company.id, s));
  }

  private async decide(company: Company & { attempts: number }, signals: Signal[]): Promise<Verdict> {
    if (signals.some((s) => s.facts.length > 0)) return this.judge.judge(company, signals);
    const problems = signals.map((s) => `${s.kind}: ${s.note ?? s.status}`).join('; ');
    // The site may just be down for a moment, so try again before settling for "no evidence".
    if (company.attempts < 2 && signals.some((s) => s.status === 'error')) {
      throw new Error(`no source could be read (${problems})`);
    }
    return noEvidenceVerdict(problems);
  }

  /** Re-reads the sheet right before writing, so sorting or inserting rows mid-run is safe. */
  private async sync(synced: Set<number>): Promise<void> {
    const rows: SheetRow[] = await this.sheet.read();
    const states = await this.store.companyStates([...new Set(rows.map((r) => r.key))]);
    const writes = diffRows(rows, states);
    await this.sheet.write(writes);
    for (const w of writes) synced.add(w.row);
  }

  /** Progress updates are nice to have. The sync at the end of the run is the one that counts. */
  private async trySync(synced: Set<number>): Promise<void> {
    await this.sync(synced).catch((err) => console.warn('progress sync failed:', err.message));
  }
}

function uniqueByKey(rows: SheetRow[]): SheetRow[] {
  const first = new Map<string, SheetRow>();
  for (const row of rows) if (!first.has(row.key)) first.set(row.key, row);
  return [...first.values()];
}

function noEvidenceVerdict(problems: string): Verdict {
  return {
    fit: 'insufficient_evidence',
    confidence: 0,
    modelConfidence: 0,
    reasoning: `No source returned a usable fact, so there is nothing to judge. ${problems}`,
    criteria: [],
    evidence: [],
    followUpQuestion: 'What is the company’s working website, and does it build its own AI models?',
    adjustments: ['the LLM was not called because there were no facts'],
    model: 'none',
  };
}
