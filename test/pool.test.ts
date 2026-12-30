import { parse } from 'pg-connection-string';
import { expect, it } from 'vitest';
import { connectionString } from '../src/db/pool.js';

const base = { DATABASE_SSL: 'off' as const };

it.each(['plain123', 'a@b#c', 'p/w?x:y', '100%20&=+ space'])('passes the password %j through unchanged', (password) => {
  const url = connectionString({ ...base, DATABASE_URL: 'postgresql://me.ref@db.example:5432/postgres', DATABASE_PASSWORD: password });
  expect(parse(url)).toMatchObject({ user: 'me.ref', password, host: 'db.example', port: '5432', database: 'postgres' });
});

it('replaces a password that is already in the url', () => {
  const url = connectionString({ ...base, DATABASE_URL: 'postgresql://me:PASSWORD@db.example/x', DATABASE_PASSWORD: 'real' });
  expect(parse(url).password).toBe('real');
});

it('explains a broken url without printing it', () => {
  const broken = () => connectionString({ ...base, DATABASE_URL: 'postgresql://me:se#cret@db.example:5432/x' });
  expect(broken).toThrow('DATABASE_PASSWORD');
  expect(broken).not.toThrow('cret');
});
