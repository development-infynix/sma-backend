import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Pool } from 'pg';
import * as schema from './schema/index.js';

/** The committed migrations, resolved from this file so src/ and dist/ both work. */
export const defaultMigrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

type MigrationOptions = {
  migrationsFolder?: string;
  /** Schema for drizzle's bookkeeping table. Defaults to drizzle's own ("drizzle"). */
  migrationsSchema?: string;
};

export async function runMigrations(pool: Pool, options: MigrationOptions = {}): Promise<void> {
  await migrate(drizzle(pool, { schema }), {
    migrationsFolder: options.migrationsFolder ?? defaultMigrationsFolder,
    ...(options.migrationsSchema ? { migrationsSchema: options.migrationsSchema } : {}),
  });
}
