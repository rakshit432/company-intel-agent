import { readFile } from 'node:fs/promises';
import pg from 'pg';
import type { Config } from '../config.js';

// bigint ids fit comfortably in a JS number here, and strings are awkward in the API.
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

export function createPool(config: Pick<Config, 'DATABASE_URL' | 'DATABASE_SSL'>): pg.Pool {
  const ssl =
    config.DATABASE_SSL === 'off' ? false : { rejectUnauthorized: config.DATABASE_SSL === 'verify' };
  const pool = new pg.Pool({
    connectionString: config.DATABASE_URL,
    ssl,
    max: 5,
    connectionTimeoutMillis: 15_000,
  });
  // A dropped idle connection emits here. Without a listener it would crash the process.
  pool.on('error', (err) => console.error('postgres idle client error:', err.message));
  return pool;
}

export async function migrate(pool: pg.Pool): Promise<void> {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await pool.query(sql);
}
