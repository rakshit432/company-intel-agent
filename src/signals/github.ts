import { fetchWithTimeout } from '../net.js';
import type { Signal } from '../types.js';
import { toFacts } from './extract.js';

interface Repo {
  name: string;
  description: string | null;
  stargazers_count: number;
  pushed_at: string;
  fork: boolean;
  html_url: string;
  topics?: string[];
}

export async function collectGitHub(
  opts: { linked: string | null; guess: string | null; domain: string | null; token?: string },
  request = fetchWithTimeout,
): Promise<Signal> {
  const get = async (path: string) => {
    const res = await request(`https://api.github.com${path}`, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'company-intel-agent',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub API answered HTTP ${res.status}`);
    return res.json();
  };

  const handle = opts.linked ?? opts.guess;
  const none = (note: string): Signal => ({ kind: 'github', status: 'empty', facts: [], note });
  if (!handle) return none('no GitHub account known');
  const account = (await get(`/users/${encodeURIComponent(handle)}`)) as {
    login: string;
    blog: string | null;
    public_repos: number;
    html_url: string;
  } | null;
  if (!account) return none(`no GitHub account called ${handle}`);
  // A guessed name is often somebody else. Only trust it if the profile points back at the company's site.
  if (!opts.linked && !(opts.domain && account.blog?.toLowerCase().includes(opts.domain))) {
    return none(`github.com/${handle} exists but does not link back to the company, ignored`);
  }

  const repos = ((await get(`/users/${encodeURIComponent(handle)}/repos?per_page=100&sort=pushed`)) ?? []) as Repo[];
  const own = repos.filter((r) => !r.fork);
  if (own.length === 0) return none(`github.com/${handle} has no public repositories of its own`);
  const cutoff = Date.now() - 90 * 86_400_000;
  const active = own.filter((r) => Date.parse(r.pushed_at) > cutoff).length;
  const top = [...own].sort((a, b) => b.stargazers_count - a.stargazers_count).slice(0, 7);
  return {
    kind: 'github',
    status: 'ok',
    facts: toFacts('github', [
      {
        text: `GitHub account ${account.login} has ${account.public_repos} public repositories, ${active} of the latest ${own.length} updated in the last 90 days`,
        url: account.html_url,
      },
      ...top.map((r) => ({
        text: `Repository ${r.name} (${r.stargazers_count} stars): ${r.description ?? 'no description'}${r.topics?.length ? ` [${r.topics.slice(0, 6).join(', ')}]` : ''}`,
        url: r.html_url,
      })),
    ]),
  };
}
