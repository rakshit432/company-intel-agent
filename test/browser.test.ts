import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UrlGuard } from '../src/net.js';
import { SiteReader } from '../src/signals/browser.js';

// Rendered by script on purpose: a plain HTTP fetch of this page would see no content at all.
const HOME = `<title>Acme AI</title><meta name="description" content="Models for hospitals">
<div id="app"></div><script>
setTimeout(() => { document.getElementById('app').innerHTML = \`
  <h1>We train clinical language models</h1>
  <p>Our own models are fine-tuned on radiology reports.</p>
  <p style="display:none">This hidden paragraph must not be read</p>
  <a href="/careers">Careers</a>
  <a href="https://github.com/acme-ai">GitHub</a>\`; }, 300);
</script>`;

const PAGES: Record<string, [number, string]> = {
  '/': [200, HOME],
  '/careers': [200, '<h1>Join us in the lab</h1><a href="/jobs-list">See open roles</a>'],
  '/jobs-list': [200, '<ul><li>Machine Learning Engineer</li><li>Research Scientist, Evaluation</li><li>Office Manager</li></ul>'],
};

let server: Server;
let base: string;
let handler: (path: string) => [number, string, Record<string, string>?];
const reader = new SiteReader(new UrlGuard(true), true);

beforeAll(async () => {
  server = createServer((req, res) => {
    const [status, body, headers] = handler(req.url!);
    res.writeHead(status, { 'content-type': 'text/html', ...headers }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}/`;
});
afterAll(async () => {
  await reader.close();
  server.close();
});

describe('SiteReader', () => {
  it('reads script-rendered pages and follows the careers page to the job list', async () => {
    handler = (p) => PAGES[p] ?? [404, ''];
    const { website, careers } = await reader.read(base);
    const text = website.facts.map((f) => f.text).join('\n');
    expect(website.status).toBe('ok');
    expect(text).toContain('We train clinical language models');
    expect(text).toContain('github.com/acme-ai');
    expect(text).not.toContain('hidden paragraph');
    expect(careers.facts[0]?.text).toBe('Careers page lists 3 role titles, 2 of them in AI, ML or data work');
    expect(careers.facts[0]?.url).toContain('/jobs-list');
  }, 40_000);

  it('stops at a bot check instead of trying to get past it', async () => {
    handler = () => [403, '<title>Just a moment...</title><p>Verify you are human</p>'];
    const { website, careers } = await reader.read(base);
    expect(website).toMatchObject({ status: 'blocked', note: 'site answered HTTP 403' });
    expect(careers.status).toBe('blocked');
  }, 40_000);

  it('respects robots.txt', async () => {
    handler = (p) => (p === '/robots.txt' ? [200, 'User-agent: *\nDisallow: /'] : PAGES['/']!);
    expect((await reader.read(base)).website).toMatchObject({ status: 'blocked', note: 'robots.txt disallows this page' });
  }, 40_000);

  it('reports a dead site as an error and keeps working afterwards', async () => {
    const dead = await reader.read('http://localhost:1/');
    expect(dead.website.status).toBe('error');
    handler = (p) => PAGES[p] ?? [404, ''];
    expect((await reader.read(base)).website.status).toBe('ok');
  }, 40_000);

  it('refuses private addresses in normal mode', async () => {
    const strict = new SiteReader(new UrlGuard());
    expect((await strict.read(base)).website).toMatchObject({ status: 'error', facts: [] });
    await strict.close();
  }, 40_000);
});
