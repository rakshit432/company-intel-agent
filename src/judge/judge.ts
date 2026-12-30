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

/** Asks one model after another until one gives a usable answer. */
export class FallbackJudge implements Judge {
  constructor(
    private readonly models: Model[],
    private readonly retryDelayMs = 3_000,
  ) {}

  async judge(company: Company, signals: Signal[]): Promise<Verdict> {
    const input = buildInput(company, signals);
    const errors: string[] = [];
    let limited = 0;
    for (const model of this.models) {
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
    }
    const last = errors.at(-1) ?? 'no model configured';
    if (limited > 0 && limited === this.models.length) throw new QuotaError(`every LLM is out of free quota (${last})`);
    throw new Error(`every LLM failed (${last})`);
  }
}

function describe(err: unknown): string {
  if (err instanceof SyntaxError) return 'answer was not valid JSON';
  if (err instanceof Error && err.name === 'ZodError') return 'answer did not match the schema';
  return errorMessage(err).slice(0, 200);
}
