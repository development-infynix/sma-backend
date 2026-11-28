import { Pool } from 'pg';
import { loadLocalEnv } from '../load-env.js';
import { pgConfig } from '../pg-config.js';
import { seedDatabase } from './seed.js';

loadLocalEnv();

const pool = new Pool(pgConfig({ unpooled: true }));
const client = await pool.connect();

try {
  await client.query('begin');
  await seedDatabase(client);
  await client.query('commit');
  console.log('Demo auth, salon, settings, and checklist fixtures are ready.');
} catch (error) {
  await client.query('rollback');
  console.error('Demo seed failed.', error);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
