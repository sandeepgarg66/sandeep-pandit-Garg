import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

const globalForSql = globalThis as typeof globalThis & {
  _postgresPool?: Pool;
};

const getRuntimeEnv = (): Record<string, string | undefined> => {
  const proc = (globalThis as unknown as {
    process?: { env?: Record<string, string | undefined> };
  }).process;
  return proc?.env ?? {};
};

export const createPool = (): Pool => {
  if (!globalForSql._postgresPool) {
    const env = getRuntimeEnv();
    globalForSql._postgresPool = new Pool({
      host: env.SQL_HOST,
      user: env.SQL_USER,
      password: env.SQL_PASSWORD,
      database: env.SQL_DB_NAME,
      max: 10,
      connectionTimeoutMillis: 15000,
    });

    globalForSql._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return globalForSql._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });
