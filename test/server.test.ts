import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Store } from '../src/db/store.js';
import { createApp } from '../src/server.js';

const TOKEN = 'a-long-enough-test-token';
const started: [string, boolean][] = [];
let server: Server;
let base: string;

beforeAll(async () => {
  const store = {
    companyDetail: async () => null,
    recentRuns: async () => [{ id: 7, status: 'running' }],
    ping: async () => {
      throw new Error('password=hunter2');
    },
  } as unknown as Store;
  const runner = {
    start: async (trigger: string, force = false) => {
      started.push([trigger, force]);
      return trigger === 'github' ? null : 8;
    },
  };
  server = createApp({ store, runner, runToken: TOKEN, sheetId: 's' }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const post = (body: unknown, token?: string) =>
  fetch(`${base}/api/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

it('lets anyone start a normal run, but not in quick succession', async () => {
  const res = await post({});
  expect(res.status).toBe(202);
  expect(await res.json()).toEqual({ status: 'started', runId: 8 });
  expect((await post({})).status).toBe(429);
});

it('needs the token to force a run', async () => {
  expect((await post({ force: true })).status).toBe(401);
  expect((await post({ force: true }, 'wrong')).status).toBe(401);
  expect((await post({ force: true }, TOKEN)).status).toBe(202);
  expect(started).toEqual([['manual', false], ['manual', true]]);
});

it('points to the active run when one is already going', async () => {
  expect(await (await post({ source: 'github' }, TOKEN)).json()).toEqual({ status: 'already_running', runId: 7 });
});

it('answers bad input clearly and hides internal errors', async () => {
  expect((await fetch(`${base}/api/companies/abc`)).status).toBe(400);
  expect((await fetch(`${base}/api/companies/1`)).status).toBe(404);
  expect((await post({ force: 'yes' })).status).toBe(400);
  const broken = await fetch(`${base}/healthz`);
  expect(broken.status).toBe(500);
  expect(await broken.text()).not.toContain('hunter2');
});
