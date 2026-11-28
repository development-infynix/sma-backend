import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema/index.js';
import { pgConfig } from './pg-config.js';

if (!process.env.DATABASE_URL_UNPOOLED) {
  process.loadEnvFile();
}

const pool = new Pool(pgConfig({ unpooled: true }));

try {
  await migrate(drizzle(pool, { schema }), { migrationsFolder: './drizzle' });
  console.log('Database migrations applied.');
} catch (error) {
  console.error('Database migration failed.', error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
