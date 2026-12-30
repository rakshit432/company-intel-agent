import { errorMessage, sleep } from '../net.js';
import type { Company, Signal, Verdict } from '../types.js';
import { answerSchema } from './answer.js';
import { ground } from './ground.js';
import { RateLimited, type Model } from './models.js';
import { buildInput, INSTRUCTIONS } from './prompt.js';

export interface Judge {
  judge(company: Company, signals: Signal[]): Promise<Verdict>;
}

/** Every configured model is out of quota. The run stops judging and retries on a later tick. */
export class QuotaError extends Error {}

const REST_MS = 10 * 60_000;

/** Asks one model after another until one gives a usable answer. */
export class FallbackJudge implements Judge {
  private resting = new Map<string, number>();

  constructor(
    private readonly models: Model[],
    private readonly retryDelayMs = 3_000,
  ) {}

  async judge(company: Company, signals: Signal[]): Promise<Verdict> {
    const input = buildInput(company, signals);
    const errors: string[] = [];
    let limited = 0;
    // Skip models that just failed, so one overloaded provider does not slow down every company.
    const awake = this.models.filter((m) => (this.resting.get(m.name) ?? 0) <= Date.now());
    const available = awake.length > 0 ? awake : this.models;
    for (const model of available) {
      // Two tries per model covers a brief 503 or one malformed answer.
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const text = await model.generate(INSTRUCTIONS, input);
          return ground(answerSchema.parse(JSON.parse(text)), signals, model.name);
        } catch (err) {
          errors.push(`${model.name}: ${describe(err)}`);
          console.warn(`${company.name}: ${errors.at(-1)}`);
          if (err instanceof RateLimited) {
            limited++;
            break;
          }
          if (attempt === 1) await sleep(this.retryDelayMs);
        }
      }
      this.resting.set(model.name, Date.now() + REST_MS);
    }
    const last = errors.at(-1) ?? 'no model configured';
    if (limited > 0 && limited === available.length) throw new QuotaError(`every LLM is out of free quota (${last})`);
    throw new Error(`every LLM failed (${last})`);
  }
}

function describe(err: unknown): string {
  if (err instanceof SyntaxError) return 'answer was not valid JSON';
  if (err instanceof Error && err.name === 'ZodError') return 'answer did not match the schema';
  return errorMessage(err).slice(0, 200);
}
