import { describe, expect, it } from 'vitest';
import { companyKey, isPrivateAddress, normalizeWebsite, UrlGuard } from '../src/net.js';

describe('normalizeWebsite', () => {
  it.each([
    ['Example.com', 'https://example.com/'],
    ['https://www.example.com/about?x=1', 'https://www.example.com/'],
    [' http://example.com ', 'http://example.com/'],
  ])('cleans %s', (input, expected) => expect(normalizeWebsite(input)).toBe(expected));

  it.each(['', 'not a url', 'n/a', 'ftp://example.com', 'javascript:alert(1)', 'https://user:pw@example.com'])(
    'rejects %j',
    (input) => expect(normalizeWebsite(input)).toBeNull(),
  );
});

describe('companyKey', () => {
  it('treats www and scheme differences as one company', () => {
    expect(companyKey('Acme', 'https://www.acme.com/')).toBe(companyKey('ACME Inc', 'http://acme.com/'));
  });
  it('falls back to the name', () => {
    expect(companyKey('  Acme   Labs ', null)).toBe('name:acme labs');
  });
});

describe('private address guard', () => {
  it.each(['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '172.20.0.1', '::1', 'fd00::1', '::ffff:10.0.0.1'])(
    'blocks %s',
    (ip) => expect(isPrivateAddress(ip)).toBe(true),
  );
  it.each(['8.8.8.8', '172.32.0.1', '2606:4700::1111'])('allows %s', (ip) =>
    expect(isPrivateAddress(ip)).toBe(false),
  );
  it('blocks odd spellings of localhost', async () => {
    const guard = new UrlGuard();
    await expect(guard.assertPublic('http://2130706433/')).rejects.toThrow('not a public address');
    await expect(guard.assertPublic('http://[::1]/')).rejects.toThrow('not a public address');
    await expect(guard.assertPublic('file:///etc/passwd')).rejects.toThrow('only http');
  });
});
