import { chromium, type Browser, type Page } from 'playwright';
import robotsParser from 'robots-parser';
import { guardedFetch, isPrivateAddress, USER_AGENT, type UrlGuard } from '../net.js';
import type { Signal } from '../types.js';
import {
  blockedReason,
  careersFacts,
  careersLink,
  jobListLink,
  roleTitles,
  websiteFacts,
  type PageContent,
} from './extract.js';

const NAV_TIMEOUT = 25_000;
const SETTLE_TIMEOUT = 5_000;
const SITE_TIMEOUT = 90_000;

// Runs inside the page. Kept as a string so the TypeScript build cannot inject helpers into it.
const READ_PAGE = `(() => {
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const blocks = [];
  const seen = new Set();
  for (const el of document.querySelectorAll('h1,h2,h3,h4,p,li,blockquote,td')) {
    if (blocks.length >= 600) break;
    const text = clean(el.innerText);
    if (text.length < 12 || text.length > 600 || seen.has(text) || !el.getClientRects().length) continue;
    if (el.closest('nav,footer,[class*="cookie" i],[id*="cookie" i]')) continue;
    seen.add(text);
    blocks.push(text);
  }
  return {
    title: clean(document.title),
    description: clean(document.querySelector('meta[name="description"],meta[property="og:description"]')?.content),
    blocks,
    links: [...document.links].slice(0, 1500).map((a) => ({ text: clean(a.innerText).slice(0, 200), href: a.href })),
    hasPasswordField: !!document.querySelector('input[type="password"]'),
  };
})()`;

class BlockedError extends Error {}

export interface SiteSignals {
  website: Signal;
  careers: Signal;
}

/** One browser per run and one page at a time, which is what fits in a 512 MB container. */
export class SiteReader {
  private browser: Browser | null = null;
  private hostChecks = new Map<string, Promise<boolean>>();

  constructor(
    private readonly guard: UrlGuard,
    private readonly allowPrivate = false,
  ) {}

  async read(website: string): Promise<SiteSignals> {
    const context = await (await this.getBrowser()).newContext({
      userAgent: USER_AGENT,
      locale: 'en-US',
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    // Closing the context makes whatever is pending throw, so a hung site cannot hold up the run.
    const timer = setTimeout(() => void context.close().catch(() => {}), SITE_TIMEOUT);
    try {
      await context.route('**/*', async (route) => {
        const request = route.request();
        const skip = ['image', 'media', 'font'].includes(request.resourceType());
        if (skip || !(await this.isPublic(request.url()))) return route.abort();
        return route.continue();
      });
      const page = await context.newPage();
      let home: PageContent;
      try {
        home = await this.open(page, website);
      } catch (err) {
        const failed = failure('website', err);
        return { website: failed, careers: { ...failed, kind: 'careers', note: 'homepage could not be read' } };
      }
      const facts = websiteFacts(home);
      return {
        website: { kind: 'website', status: facts.length > 0 ? 'ok' : 'empty', facts },
        careers: await this.readCareers(page, home).catch((err) => failure('careers', err)),
      };
    } finally {
      clearTimeout(timer);
      await context.close().catch(() => {});
    }
  }

  async close(): Promise<void> {
    await this.browser?.close().catch(() => {});
    this.browser = null;
  }

  private async readCareers(page: Page, home: PageContent): Promise<Signal> {
    const link = careersLink(home);
    if (!link) return { kind: 'careers', status: 'empty', facts: [], note: 'no careers page linked from the homepage' };
    let current = await this.open(page, link);
    let titles = roleTitles(current);
    const list = titles.length < 3 ? jobListLink(current) : null;
    if (list) {
      const next = await this.open(page, list);
      const more = roleTitles(next);
      if (more.length > titles.length) [current, titles] = [next, more];
    }
    if (titles.length === 0) {
      return { kind: 'careers', status: 'empty', facts: [], note: `no open roles found on ${current.url}` };
    }
    return { kind: 'careers', status: 'ok', facts: careersFacts(titles, current.url) };
  }

  private async open(page: Page, url: string): Promise<PageContent> {
    await this.guard.assertPublic(url);
    if (!(await this.allowedByRobots(url))) throw new BlockedError('robots.txt disallows this page');
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
    // Client-rendered sites need a moment. Chatty ones never go idle, so stop waiting after a while.
    await page.waitForLoadState('networkidle', { timeout: SETTLE_TIMEOUT }).catch(() => {});
    // Redirects skip the route handler, so check where we really ended up before reading anything.
    const address = await response?.serverAddr();
    if (!this.allowPrivate && address && isPrivateAddress(address.ipAddress)) {
      throw new BlockedError('page resolves to a private address');
    }
    const content = { ...((await page.evaluate(READ_PAGE)) as Omit<PageContent, 'url'>), url: page.url() };
    const status = response?.status() ?? 0;
    const blocked = blockedReason(status, content);
    if (blocked) throw new BlockedError(blocked);
    if (status >= 400) throw new Error(`HTTP ${status} at ${content.url}`);
    return content;
  }

  private async allowedByRobots(url: string): Promise<boolean> {
    const robotsUrl = new URL('/robots.txt', url).href;
    try {
      const res = await guardedFetch(this.guard, robotsUrl);
      if (!res.ok) return true;
      const rules = robotsParser(robotsUrl, (await res.text()).slice(0, 200_000));
      return rules.isAllowed(url, 'company-intel-agent') ?? true;
    } catch {
      return true; // Unreachable robots.txt: the page load itself will tell us if the site is down.
    }
  }

  private isPublic(url: string): Promise<boolean> {
    if (/^(data|blob):/.test(url)) return Promise.resolve(true);
    const { origin } = new URL(url);
    let check = this.hostChecks.get(origin);
    if (!check) {
      check = this.guard.assertPublic(url).then(() => true, () => false);
      this.hostChecks.set(origin, check);
    }
    return check;
  }

  private async getBrowser(): Promise<Browser> {
    if (!this.browser?.isConnected()) {
      this.browser = await chromium.launch({
        args: ['--disable-dev-shm-usage', '--disable-gpu', '--js-flags=--max-old-space-size=192'],
      });
    }
    return this.browser;
  }
}

function failure(kind: 'website' | 'careers', err: unknown): Signal {
  const message = err instanceof Error ? err.message.split('\n')[0]! : String(err);
  return { kind, status: err instanceof BlockedError ? 'blocked' : 'error', facts: [], note: message.slice(0, 300) };
}
