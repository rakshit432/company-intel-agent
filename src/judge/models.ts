import type { Config } from '../config.js';
import { fetchWithTimeout } from '../net.js';
import { jsonSchema } from './answer.js';

/** One model at one provider. `generate` returns the raw JSON text. */
export interface Model {
  name: string;
  generate(system: string, input: string): Promise<string>;
}

export class RateLimited extends Error {}

const TIMEOUT_MS = 60_000;

async function post(url: string, headers: Record<string, string>, body: unknown, request: typeof fetchWithTimeout) {
  const res = await request(
    url,
    { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) },
    TIMEOUT_MS,
  );
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: number } };
  // OpenRouter can answer 200 and put the upstream provider's status in the body.
  const status = res.ok ? (json.error?.code ?? 200) : res.status;
  if (status === 429) throw new RateLimited('rate limited');
  if (status !== 200) throw new Error(`HTTP ${status} ${json.error?.message ?? ''}`.trim());
  return json;
}

export function geminiModel(apiKey: string, model: string, request = fetchWithTimeout): Model {
  return {
    name: `gemini/${model}`,
    async generate(system, input) {
      const body = (await post(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        { 'x-goog-api-key': apiKey },
        {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: input }] }],
          // The enum name is right: the live API rejects "application/json" in this field.
          generationConfig: { responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: jsonSchema } } },
        },
        request,
      )) as { candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
      const candidate = body.candidates?.[0];
      const text = candidate?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? '').join('');
      if (!text) throw new Error(`empty answer (${candidate?.finishReason ?? 'no candidate'})`);
      return text;
    },
  };
}

/** Groq and OpenRouter both speak the OpenAI chat format. */
function chatModel(
  provider: string,
  url: string,
  apiKey: string,
  model: string,
  extra: Record<string, unknown>,
  request: typeof fetchWithTimeout,
): Model {
  return {
    name: `${provider}/${model}`,
    async generate(system, input) {
      const body = (await post(
        url,
        { authorization: `Bearer ${apiKey}` },
        {
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: input },
          ],
          response_format: { type: 'json_schema', json_schema: { name: 'verdict', strict: true, schema: jsonSchema } },
          ...extra,
        },
        request,
      )) as { choices?: { finish_reason?: string; message?: { content?: string | null } }[] };
      const choice = body.choices?.[0];
      if (!choice?.message?.content) throw new Error(`empty answer (${choice?.finish_reason ?? 'no choice'})`);
      return choice.message.content;
    },
  };
}

export const groqModel = (key: string, model: string, request = fetchWithTimeout) =>
  chatModel('groq', 'https://api.groq.com/openai/v1/chat/completions', key, model, {}, request);

export const openRouterModel = (key: string, model: string, request = fetchWithTimeout) =>
  // require_parameters skips hosts that would silently ignore the JSON schema.
  chatModel('openrouter', 'https://openrouter.ai/api/v1/chat/completions', key, model, { provider: { require_parameters: true } }, request);

/** Every model that has a key, in the order they are tried. */
export function modelsFromConfig(config: Config): Model[] {
  const { GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY } = config;
  return [
    ...(GEMINI_API_KEY ? config.GEMINI_MODELS.map((m) => geminiModel(GEMINI_API_KEY, m)) : []),
    ...(GROQ_API_KEY ? config.GROQ_MODELS.map((m) => groqModel(GROQ_API_KEY, m)) : []),
    ...(OPENROUTER_API_KEY ? config.OPENROUTER_MODELS.map((m) => openRouterModel(OPENROUTER_API_KEY, m)) : []),
  ];
}
