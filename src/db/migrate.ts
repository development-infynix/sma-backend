import { Pool } from 'pg';
import { loadLocalEnv } from './load-env.js';
import { runMigrations } from './migrations.js';
import { pgConfig } from './pg-config.js';

loadLocalEnv();

const pool = new Pool(pgConfig({ unpooled: true }));

try {
  await runMigrations(pool);
  console.log('Database migrations applied.');
} catch (error) {
  console.error('Database migration failed.', error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
