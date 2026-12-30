import { fetchWithTimeout, sleep } from '../net.js';
import type { Company, Signal, Verdict } from '../types.js';
import { answerSchema, jsonSchema } from './answer.js';
import { ground } from './ground.js';
import { buildInput, INSTRUCTIONS } from './prompt.js';

export interface Judge {
  judge(company: Company, signals: Signal[]): Promise<Verdict>;
}

/** Every configured model is out of quota. The run stops judging and retries on a later tick. */
export class QuotaError extends Error {}

class RateLimited extends Error {}

interface GeminiResponse {
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  error?: { message?: string };
}

export class GeminiJudge implements Judge {
  constructor(
    private readonly apiKey: string,
    private readonly models: string[],
    private readonly request = fetchWithTimeout,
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
          const text = await this.generate(model, input);
          return ground(answerSchema.parse(JSON.parse(text)), signals, model);
        } catch (err) {
          errors.push(`${model}: ${describe(err)}`);
          if (err instanceof RateLimited) {
            limited++;
            break;
          }
          if (attempt === 1) await sleep(this.retryDelayMs);
        }
      }
    }
    const message = errors.at(-1) ?? 'no model configured';
    if (limited > 0 && limited === this.models.length) throw new QuotaError(`LLM free quota used up (${message})`);
    throw new Error(`LLM failed (${message})`);
  }

  private async generate(model: string, input: string): Promise<string> {
    const res = await this.request(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: INSTRUCTIONS }] },
          contents: [{ role: 'user', parts: [{ text: input }] }],
          // The enum name is right: the live API rejects "application/json" in this field.
          generationConfig: { responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: jsonSchema } } },
        }),
      },
      60_000,
    );
    const body = (await res.json().catch(() => ({}))) as GeminiResponse;
    if (res.status === 429) throw new RateLimited('rate limited');
    if (!res.ok) throw new Error(`HTTP ${res.status} ${body.error?.message ?? ''}`.trim());
    const candidate = body.candidates?.[0];
    const text = candidate?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? '').join('');
    if (!text) throw new Error(`empty answer (${candidate?.finishReason ?? 'no candidate'})`);
    return text;
  }
}

function describe(err: unknown): string {
  if (err instanceof SyntaxError) return 'answer was not valid JSON';
  if (err instanceof Error && err.name === 'ZodError') return 'answer did not match the schema';
  return err instanceof Error ? err.message.slice(0, 200) : String(err);
}
