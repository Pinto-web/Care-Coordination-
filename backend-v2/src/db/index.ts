import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { env } from '../config/env';
import * as schema from './schema';

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;

function resolvePgSsl(): false | { rejectUnauthorized: boolean } {
  if (env.DATABASE_SSL === 'disable') return false;
  if (/[?&]sslmode=(verify-ca|verify-full)/i.test(env.DATABASE_URL)) {
    return { rejectUnauthorized: true };
  }
  if (env.DATABASE_SSL === 'require') return { rejectUnauthorized: false };
  // auto: enable TLS when URL explicitly requests sslmode (Render/Neon/Supabase/Railway external)
  if (/[?&]sslmode=(require|no-verify)/i.test(env.DATABASE_URL)) {
    return { rejectUnauthorized: false };
  }
  return false;
}

export function getDb() {
  if (!db) {
    const ssl = resolvePgSsl();
    pool = new Pool({
      connectionString: env.DATABASE_URL,
      ...(ssl ? { ssl } : {}),
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });

    pool.on('error', (err) => {
      console.error('Unexpected PostgreSQL pool error:', err.message);
    });

    db = drizzle(pool, { schema });
  }
  return db;
}

export function getPool() {
  if (!pool) getDb(); // ensure pool is created
  return pool;
}

export async function closeDb() {
  if (pool) {
    const p = pool;
    // @ts-expect-error reset singleton references on close
    pool = undefined;
    // @ts-expect-error reset singleton references on close
    db = undefined;
    await p.end();
  }
}

// Re-export schema types for convenience
export { schema };
