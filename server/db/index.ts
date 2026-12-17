// Database access layer. Speaks PostgreSQL either through `pg` (DATABASE_URL)
// or an embedded PGlite instance for zero-dependency local development.

import fs from 'node:fs';
import { config } from '../config';

export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}

export interface Q {
  query<T = any>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
  /** Run multiple statements without parameters */
  exec(sql: string): Promise<void>;
}

export interface DB extends Q {
  kind: 'pg' | 'pglite';
  tx<T>(fn: (q: Q) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

function normalizeParams(params?: unknown[]): unknown[] | undefined {
  if (!params) return params;
  return params.map((p) => {
    if (p === undefined) return null;
    if (p !== null && typeof p === 'object' && !(p instanceof Date) && !Buffer.isBuffer(p) && !Array.isArray(p)) return JSON.stringify(p);
    return p;
  });
}

async function createPg(url: string): Promise<DB> {
  const pg = (await import('pg')).default;
  pg.types.setTypeParser(1700, (v: string) => (v === null ? null : parseFloat(v))); // numeric
  pg.types.setTypeParser(20, (v: string) => (v === null ? null : Number(v))); // int8
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX || 20) });
  const wrap = (c: { query: (t: string, p?: unknown[]) => Promise<any> }): Q => ({
    async query(text, params) {
      const r = await c.query(text, normalizeParams(params));
      return { rows: r.rows, rowCount: r.rowCount ?? r.rows.length };
    },
    async exec(sql) {
      await c.query(sql);
    },
  });
  return {
    kind: 'pg',
    ...wrap(pool),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const res = await fn(wrap(client));
        await client.query('COMMIT');
        return res;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

async function createPglite(dir: string | null): Promise<DB> {
  const { PGlite, types } = await import('@electric-sql/pglite');
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const parsers = {
    [types.NUMERIC]: (v: string) => (v === null ? null : parseFloat(v)),
    [types.INT8]: (v: string) => (v === null ? null : Number(v)),
  };
  const db = dir ? new PGlite(dir, { parsers }) : new PGlite({ parsers });
  await db.waitReady;
  const wrap = (c: { query: (t: string, p?: unknown[]) => Promise<any>; exec: (s: string) => Promise<any> }): Q => ({
    async query(text, params) {
      const r = await c.query(text, normalizeParams(params));
      return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
    },
    async exec(sql) {
      await c.exec(sql);
    },
  });
  return {
    kind: 'pglite',
    ...wrap(db),
    async tx(fn) {
      return db.transaction(async (t) => fn(wrap(t)));
    },
    async close() {
      await db.close();
    },
  };
}

let instance: DB | null = null;

export async function initDb(opts: { memory?: boolean } = {}): Promise<DB> {
  if (instance) return instance;
  if (config.databaseUrl && !opts.memory) instance = await createPg(config.databaseUrl);
  else instance = await createPglite(opts.memory ? null : config.pgliteDir);
  return instance;
}

export function db(): DB {
  if (!instance) throw new Error('Database not initialised');
  return instance;
}

export async function closeDb() {
  if (instance) await instance.close();
  instance = null;
}

/** Run fn inside a savepoint so a failure only rolls back that unit of work. */
export async function savepoint<T>(q: Q, fn: () => Promise<T>): Promise<T> {
  const name = 'sp_' + Math.random().toString(36).slice(2, 10);
  await q.query(`SAVEPOINT ${name}`);
  try {
    const r = await fn();
    await q.query(`RELEASE SAVEPOINT ${name}`);
    return r;
  } catch (e) {
    await q.query(`ROLLBACK TO SAVEPOINT ${name}`);
    throw e;
  }
}
