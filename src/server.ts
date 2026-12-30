import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { z } from 'zod';
import type { Store } from './db/store.js';
import type { Runner } from './pipeline/runner.js';

const MANUAL_COOLDOWN_MS = 10_000;

const runRequest = z.object({
  force: z.boolean().default(false),
  source: z.enum(['manual', 'github']).default('manual'),
});

export function createApp(deps: { store: Store; runner: Pick<Runner, 'start'>; runToken: string; sheetId: string }) {
  const { store, runner, runToken, sheetId } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '10kb' }));
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

  app.get('/healthz', async (_req, res) => {
    await store.ping();
    res.json({ ok: true });
  });

  app.get('/api/info', (_req, res) => {
    res.json({ sheetUrl: `https://docs.google.com/spreadsheets/d/${sheetId}/edit` });
  });

  app.get('/api/companies', async (_req, res) => {
    res.json(await store.companyStates());
  });

  app.get('/api/companies/:id', async (req, res) => {
    const company = await store.companyDetail(parseId(req.params.id));
    if (!company) return void res.status(404).json({ error: 'no such company' });
    res.json(company);
  });

  app.get('/api/runs', async (_req, res) => {
    res.json(await store.recentRuns());
  });

  app.get('/api/runs/:id', async (req, res) => {
    const run = await store.run(parseId(req.params.id));
    if (!run) return void res.status(404).json({ error: 'no such run' });
    res.json(run);
  });

  let lastManual = 0;
  app.post('/api/runs', async (req, res) => {
    const { force, source } = runRequest.parse(req.body ?? {});
    const trusted = hasToken(req, runToken);
    // Anyone may ask for a normal run: it only touches rows that are due, so it cannot burn quota.
    // Re-judging everything can, so that needs the token.
    if ((force || source === 'github') && !trusted) {
      return void res.status(401).json({ error: 'this needs a valid bearer token' });
    }
    if (!trusted) {
      const wait = lastManual + MANUAL_COOLDOWN_MS - Date.now();
      if (wait > 0) {
        res.setHeader('retry-after', Math.ceil(wait / 1000));
        return void res.status(429).json({ error: 'a run was just requested, try again in a few seconds' });
      }
      lastManual = Date.now();
    }
    const id = await runner.start(source, force);
    if (id !== null) return void res.status(202).json({ status: 'started', runId: id });
    const active = (await store.recentRuns(5)).find((r) => r.status === 'running');
    res.status(202).json({ status: 'already_running', runId: active?.id ?? null });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not found' });
  });
  app.use((err: Error & { status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    if (err instanceof z.ZodError) {
      return void res.status(400).json({ error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    }
    if (err.status && err.status < 500) return void res.status(err.status).json({ error: err.message });
    console.error('request failed:', err.message);
    res.status(500).json({ error: 'something went wrong' });
  });
  return app;
}

function parseId(raw: string | undefined): number {
  return z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).parse(raw);
}

function hasToken(req: Request, expected: string): boolean {
  const given = Buffer.from(req.headers.authorization?.replace(/^Bearer /, '') ?? '');
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}
