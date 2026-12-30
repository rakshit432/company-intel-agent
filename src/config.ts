import { z } from 'zod';

const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

// An empty value in a .env file or a hosting dashboard should behave like a missing one.
const optional = z.string().optional().transform((v) => v?.trim() || undefined);

const schema = z.object({
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().min(1),
  // Supabase's pooler presents a cert signed by its own CA, hence "no-verify" there.
  DATABASE_SSL: z.enum(['off', 'verify', 'no-verify']).default('off'),

  GOOGLE_SHEET_ID: z.string().min(1),
  GOOGLE_SHEET_TAB: z.string().default('Companies'),
  GOOGLE_SERVICE_ACCOUNT_JSON: z.string().min(1),

  GEMINI_API_KEY: z.string().min(1),
  // Tried left to right. Each model has its own free quota, so a 429 on one moves to the next.
  GEMINI_MODELS: z
    .string()
    .default('gemini-3.8-flash,gemini-3.5-flash-lite')
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean)),
  GITHUB_API_TOKEN: optional,

  RUN_TOKEN: z.string().min(16),
  SCHEDULE_CRON: z.string().default('*/5 * * * *'),
  MAX_COMPANIES_PER_RUN: z.coerce.number().int().positive().default(10),
  REFRESH_DAYS: z.coerce.number().positive().default(7),
  SIGNAL_TTL_HOURS: z.coerce.number().positive().default(24),
  COMPANY_TIMEOUT_MS: z.coerce.number().positive().default(150_000),

  // Only for tests and local fixtures. Never set this on a public deployment.
  ALLOW_PRIVATE_HOSTS: flag,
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
