import { z } from 'zod';

const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

// An empty value in a .env file or a hosting dashboard should behave like a missing one.
const optional = z.string().optional().transform((v) => v?.trim() || undefined);

const list = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean));

const schema = z.object({
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().min(1),
  // Optional. Keeps the password out of the URL, where symbols like @ and # would need escaping.
  DATABASE_PASSWORD: optional,
  // Supabase's pooler presents a cert signed by its own CA, hence "no-verify" there.
  DATABASE_SSL: z.enum(['off', 'verify', 'no-verify']).default('off'),

  GOOGLE_SHEET_ID: z.string().min(1),
  // Empty means the first tab.
  GOOGLE_SHEET_TAB: optional,
  GOOGLE_SERVICE_ACCOUNT_JSON: z.string().min(1),

  // At least one of the three keys is needed. Models are tried top to bottom, left to right.
  GEMINI_API_KEY: optional,
  GEMINI_MODELS: list('gemini-3.8-flash,gemini-3.5-flash-lite'),
  GROQ_API_KEY: optional,
  GROQ_MODELS: list('openai/gpt-oss-120b,openai/gpt-oss-20b'),
  OPENROUTER_API_KEY: optional,
  // openrouter/free picks any free model that supports what the request needs.
  OPENROUTER_MODELS: list('z-ai/glm-5.3:free,openrouter/free'),
  GITHUB_API_TOKEN: optional,

  RUN_TOKEN: z.string().min(16),
  SCHEDULE_CRON: z.string().default('*/5 * * * *'),
  MAX_COMPANIES_PER_RUN: z.coerce.number().int().positive().default(10),
  REFRESH_DAYS: z.coerce.number().positive().default(7),
  SIGNAL_TTL_HOURS: z.coerce.number().positive().default(24),

  // Only for tests and local fixtures. Never set this on a public deployment.
  ALLOW_PRIVATE_HOSTS: flag,
}).refine((c) => c.GEMINI_API_KEY || c.GROQ_API_KEY || c.OPENROUTER_API_KEY, {
  path: ['GEMINI_API_KEY'],
  message: 'set at least one of GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY',
});

export type Config = z.output<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // Print names and reasons only, so a bad value never ends up in the logs.
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration\n  ${problems.join('\n  ')}`);
  }
  return parsed.data;
}
