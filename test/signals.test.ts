import { describe, expect, it } from 'vitest';
import { careersFacts, careersLink, findHandle, roleTitles, type PageContent } from '../src/signals/extract.js';
import { collectGitHub } from '../src/signals/github.js';
import { collectHuggingFace } from '../src/signals/huggingface.js';
import { collectNews } from '../src/signals/news.js';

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

it('counts a role listed twice once, and leaves sales roles out of the AI count', () => {
  const titles = roleTitles(page({ blocks: ['ML Engineer Delhi Full Time', 'ML Engineer', 'Sales Specialist, Document AI', 'Data Scientist, Evaluations'] }));
  expect(titles).toEqual(['ML Engineer', 'Sales Specialist, Document AI', 'Data Scientist, Evaluations']);
  expect(careersFacts(titles, 'u')[0]?.text).toContain('3 role titles, 2 of them');
});

it('keeps stories that name the company and are not its own posts, most discussed first', async () => {
  const hit = (title: string, url: string | null, points: number) => ({ objectID: '1', title, url, points, created_at: '2026-05-01T00:00:00Z' });
  const hits = [
    hit('Acme raises $5M', 'https://press.example/a', 3),
    hit('Acmeville votes', 'https://press.example/b', 99),
    hit('Why ACME won', null, 50),
    hit('Introducing Acme 2', 'https://blog.acme.com/2', 200),
  ];
  const s = await collectNews({ name: 'Acme', domain: 'acme.com' }, async () => Response.json({ hits }));
  expect(s.facts.map((f) => f.text)).toEqual(['2026-05-01: Why ACME won, 50 points', '2026-05-01: Acme raises $5M (press.example), 3 points']);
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

it('tries the GitHub name on Hugging Face, and says so', async () => {
  const request = api({ '/api/models': [{ id: 'acme/m', downloads: 5 }] });
  expect((await collectHuggingFace({ linked: null, githubHandle: 'acme' }, request)).note).toContain('not linked');
  expect((await collectHuggingFace({ linked: 'acme', githubHandle: null }, request)).note).toBeUndefined();
  expect((await collectHuggingFace({ linked: null, githubHandle: null }, request)).status).toBe('empty');
});
