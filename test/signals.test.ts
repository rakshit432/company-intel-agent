import { describe, expect, it } from 'vitest';
import { careersLink, findHandle, roleTitles, type PageContent } from '../src/signals/extract.js';
import { collectGitHub } from '../src/signals/github.js';
import { collectHuggingFace } from '../src/signals/huggingface.js';
import { parseNews } from '../src/signals/news.js';

const page = (over: Partial<PageContent>): PageContent => ({
  url: 'https://acme.com/', title: '', description: '', blocks: [], links: [], hasPasswordField: false, ...over,
});

describe('links', () => {
  it('finds careers pages on the same site or a known job board only', () => {
    expect(careersLink(page({ links: [{ text: 'Careers', href: 'https://other.com/careers' }] }))).toBeNull();
    expect(careersLink(page({ links: [{ text: 'Careers', href: 'https://jobs.acme.com/' }] }))).toBe('https://jobs.acme.com/');
    expect(careersLink(page({ links: [{ text: 'Work here', href: 'https://jobs.lever.co/acme' }] }))).toBe('https://jobs.lever.co/acme');
  });
  it('picks the most linked account and skips non-account paths', () => {
    const hrefs = ['https://github.com/features', 'https://github.com/other/x', 'https://github.com/acme/a', 'https://github.com/acme'];
    expect(findHandle(hrefs, 'github.com')).toBe('acme');
    expect(findHandle(['https://notgithub.com/acme'], 'github.com')).toBeNull();
  });
});

it('keeps role titles and drops sentences', () => {
  const titles = roleTitles(page({ blocks: ['Senior ML Engineer', 'senior ml engineer', 'Our engineers love hard problems.', 'Berlin office'] }));
  expect(titles).toEqual(['Senior ML Engineer']);
});

it('keeps only headlines that name the company, newest first', () => {
  const item = (title: string, date: string) => `<item><title>${title}</title><link>https://n/${date}</link><pubDate>${date}</pubDate></item>`;
  const xml = `<rss><channel>${item('Acme raises $5M', '2026-01-02')}${item('Acmeville votes', '2026-03-01')}${item('Why ACME won', '2026-05-01')}</channel></rss>`;
  expect(parseNews(xml, 'Acme').map((f) => f.text)).toEqual(['2026-05-01: Why ACME won', '2026-01-02: Acme raises $5M']);
  expect(parseNews('<rss><channel></channel></rss>', 'Acme')).toEqual([]);
});

const api = (routes: Record<string, unknown>) => async (url: string) => {
  const hit = Object.entries(routes).find(([k]) => url.includes(k));
  return hit ? Response.json(hit[1]) : new Response('', { status: 404 });
};

describe('collectGitHub', () => {
  const repos = [{ name: 'model', description: 'weights', stargazers_count: 9, pushed_at: new Date().toISOString(), fork: false, html_url: 'u' }];
  it('ignores a guessed account that does not point back at the company', async () => {
    const request = api({ '/repos': repos, '/users/acme': { login: 'acme', blog: 'https://someone-else.dev', public_repos: 1, html_url: 'h' } });
    const s = await collectGitHub({ linked: null, guess: 'acme', domain: 'acme.com' }, request);
    expect(s).toMatchObject({ status: 'empty', facts: [] });
  });
  it('trusts an account the website links to', async () => {
    const request = api({ '/repos': repos, '/users/acme': { login: 'acme', blog: null, public_repos: 1, html_url: 'h' } });
    const s = await collectGitHub({ linked: 'acme', guess: null, domain: 'acme.com' }, request);
    expect(s.facts.map((f) => f.id)).toEqual(['github-1', 'github-2']);
  });
  it('treats a rate limit as an error, not as "no account"', async () => {
    const request = async () => new Response('', { status: 403 });
    await expect(collectGitHub({ linked: 'acme', guess: null, domain: null }, request)).rejects.toThrow('403');
  });
});

it('marks a guessed Hugging Face account as unconfirmed', async () => {
  const request = api({ '/api/models': [{ id: 'acme/m', downloads: 5 }] });
  expect((await collectHuggingFace({ linked: null, guess: 'acme' }, request)).note).toContain('not confirmed');
  expect((await collectHuggingFace({ linked: 'acme', guess: null }, request)).note).toBeUndefined();
});
