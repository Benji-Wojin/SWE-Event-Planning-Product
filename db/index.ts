/**
 * Drizzle ORM handle backed by Weft's Turso / libSQL D1-compatible adapter (`lib/platform/database.ts`).
 * Instantiated lazily via `getDb()` so build-time module imports do not require runtime credentials.
 */
import { env } from '@/lib/runtime';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from './schema';

/** Returns a typed Drizzle database client bound to the configured Turso/SQLite instance. */
export function getDb() {
  if (!env.DB) {
    throw new Error(
      'Database storage is not configured. See docs/vercel-deployment.md.',
    );
  }

  return drizzle(env.DB, { schema });
}
