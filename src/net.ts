import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * Anyone with the sheet link can type a URL that this server will then open, so every
 * address is checked first. Without this, "http://169.254.169.254" would read cloud metadata.
 */
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
blocked.addAddress('::', 'ipv6');
blocked.addAddress('::1', 'ipv6');
blocked.addSubnet('fc00::', 7, 'ipv6');
blocked.addSubnet('fe80::', 10, 'ipv6');
blocked.addSubnet('ff00::', 8, 'ipv6');
blocked.addSubnet('64:ff9b::', 96, 'ipv6');

export function isPrivateAddress(ip: string): boolean {
  // IPv4-mapped IPv6 (::ffff:10.0.0.1) is matched against the ipv4 rules by BlockList.
  return blocked.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}

export class UnsafeUrlError extends Error {}

export class UrlGuard {
  constructor(private readonly allowPrivate = false) {}

  async assertPublic(raw: string): Promise<void> {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new UnsafeUrlError(`only http and https are allowed, got ${url.protocol}`);
    }
    if (this.allowPrivate) return;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = isIP(host)
      ? [host]
      : (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);
    if (addresses.some(isPrivateAddress)) {
      throw new UnsafeUrlError(`${host} is not a public address`);
    }
  }
}

/** "Example.com/about" -> "https://example.com/". Returns null when it is not a web address. */
export function normalizeWebsite(input: string): string | null {
  const raw = input.trim();
  if (!raw || raw.length > 300) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null;
    return `${url.protocol}//${url.host}/`;
  } catch {
    return null;
  }
}

/** Two rows for the same domain are the same company, however the URL or name was typed. */
export function companyKey(name: string, website: string | null): string {
  if (website) return new URL(website).host.replace(/^www\./, '');
  return `name:${name.toLowerCase().replace(/\s+/g, ' ').trim()}`;
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One readable line. Node hides the useful part of a network error ("ENOTFOUND") in `cause`. */
export function errorMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = (err.cause as { code?: string } | undefined)?.code;
  return `${err.message.split('\n')[0]}${code ? ` (${code})` : ''}`.slice(0, 300);
}

export async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 15_000) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
}

export const USER_AGENT =
  'Mozilla/5.0 (compatible; company-intel-agent/1.0; +https://github.com/rakshit432/company-intel-agent)';

/** fetch for URLs we did not choose ourselves: every redirect hop is checked too. */
export async function guardedFetch(guard: UrlGuard, url: string, hops = 3): Promise<Response> {
  await guard.assertPublic(url);
  const res = await fetchWithTimeout(url, { redirect: 'manual', headers: { 'user-agent': USER_AGENT } });
  const next = res.headers.get('location');
  if (res.status >= 300 && res.status < 400 && next) {
    if (hops === 0) throw new Error('too many redirects');
    return guardedFetch(guard, new URL(next, url).href, hops - 1);
  }
  return res;
}
