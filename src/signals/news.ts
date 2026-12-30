import { fetchWithTimeout } from '../net.js';
import type { Signal } from '../types.js';
import { toFacts } from './extract.js';

interface Story {
  objectID: string;
  title: string;
  url: string | null;
  points: number;
  created_at: string;
}

const YEAR_SECONDS = 365 * 86_400;

/**
 * Stories about the company on Hacker News, through its open search API. Google News would cover
 * more, but its robots.txt disallows automated reading of the feed.
 */
export async function collectNews(
  company: { name: string; domain: string | null },
  request = fetchWithTimeout,
): Promise<Signal> {
  const query = new URLSearchParams({
    query: `"${company.name.replace(/"/g, '')}"`,
    tags: 'story',
    restrictSearchableAttributes: 'title',
    numericFilters: `created_at_i>${Math.floor(Date.now() / 1000) - YEAR_SECONDS}`,
    hitsPerPage: '30',
  });
  const res = await request(`https://hn.algolia.com/api/v1/search_by_date?${query}`);
  if (!res.ok) throw new Error(`Hacker News search answered HTTP ${res.status}`);
  const { hits } = (await res.json()) as { hits: Story[] };

  const escaped = company.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mentions = new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'iu');
  const stories = hits
    .filter((h) => mentions.test(h.title) && !isOwnPage(h.url, company.domain))
    // Points separate stories people cared about from drive-by submissions.
    .sort((a, b) => b.points - a.points)
    .slice(0, 8);
  const facts = toFacts(
    'news',
    stories.map((h) => ({
      text: `${h.created_at.slice(0, 10)}: ${h.title}${h.url ? ` (${new URL(h.url).hostname})` : ''}, ${h.points} points`,
      url: h.url ?? `https://news.ycombinator.com/item?id=${h.objectID}`,
    })),
  );
  return {
    kind: 'news',
    status: facts.length > 0 ? 'ok' : 'empty',
    facts,
    note: facts.length > 0 ? 'matched by name only, may be about a different company' : 'no stories in the past year',
  };
}

/** The company's own blog post is not independent evidence, even if somebody shared it. */
function isOwnPage(url: string | null, domain: string | null): boolean {
  if (!url || !domain) return false;
  const host = new URL(url).hostname;
  return host === domain || host.endsWith(`.${domain}`);
}
