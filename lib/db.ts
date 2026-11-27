import { Pool, type PoolClient } from 'pg';

declare global {
  // eslint-disable-next-line no-var
  var __gcPool: Pool | undefined;
}

function makePool() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const local = /localhost|127\.0\.0\.1|\/var\/run/.test(url);
  return new Pool({
    connectionString: url,
    // Serverless: keep the per-instance pool tiny and lean on Supabase's pooler.
    max: Number(process.env.PG_POOL_MAX ?? 3),
    idleTimeoutMillis: 10_000,
    ssl: local ? undefined : { rejectUnauthorized: false },
    options: '-c search_path=gc,public',
  });
}

export function pool(): Pool {
  if (!globalThis.__gcPool) globalThis.__gcPool = makePool();
  return globalThis.__gcPool;
}

export type Db = Pick<PoolClient, 'query'>;

export async function q<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool().query(text, params);
  return res.rows as T[];
}

export async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool().connect();
  try {
    await c.query('begin');
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
