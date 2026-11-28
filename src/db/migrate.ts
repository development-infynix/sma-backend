import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema/index.js';
import { loadLocalEnv } from './load-env.js';
import { pgConfig } from './pg-config.js';

loadLocalEnv();

// Resolved from this file, so it works from src/ (tsx) and dist/ (node) alike.
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

const pool = new Pool(pgConfig({ unpooled: true }));

try {
  await migrate(drizzle(pool, { schema }), { migrationsFolder });
  console.log('Database migrations applied.');
} catch (error) {
  console.error('Database migration failed.', error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
