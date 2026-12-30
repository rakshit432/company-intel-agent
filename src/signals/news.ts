import { XMLParser } from 'fast-xml-parser';
import { fetchWithTimeout, USER_AGENT } from '../net.js';
import type { Signal } from '../types.js';
import { toFacts } from './extract.js';

interface Item {
  title: string;
  link: string;
  pubDate: string;
  source?: string | { '#text': string };
}

export function parseNews(xml: string, name: string): { text: string; url: string }[] {
  const parsed = new XMLParser({ isArray: (tag) => tag === 'item', parseTagValue: false }).parse(xml);
  const items: Item[] = parsed?.rss?.channel?.item ?? [];
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The search also matches article bodies. Requiring the name in the headline cuts most of the noise.
  const mentions = new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'iu');
  return items
    .filter((i) => i.title && mentions.test(i.title))
    .map((i) => ({ ...i, time: Date.parse(i.pubDate) || 0 }))
    .sort((a, b) => b.time - a.time)
    .slice(0, 8)
    .map((i) => ({
      text: `${i.time ? new Date(i.time).toISOString().slice(0, 10) : 'undated'}: ${i.title}`,
      url: i.link,
    }));
}

export async function collectNews(name: string, request = fetchWithTimeout): Promise<Signal> {
  const query = encodeURIComponent(`"${name}" when:1y`);
  const res = await request(`https://news.google.com/rss/search?q=${query}&hl=en-US&gl=US&ceid=US:en`, {
    headers: { 'user-agent': USER_AGENT },
  });
  if (!res.ok) throw new Error(`Google News answered HTTP ${res.status}`);
  const facts = toFacts('news', parseNews(await res.text(), name));
  return {
    kind: 'news',
    status: facts.length > 0 ? 'ok' : 'empty',
    facts,
    note: facts.length > 0 ? 'matched by name only, may be about a different company' : 'no headlines in the past year',
  };
}
