import { Pool } from 'pg';
import { loadLocalEnv } from '../load-env.js';
import { pgConfig } from '../pg-config.js';
import { seedDatabase } from './seed.js';

loadLocalEnv();

const pool = new Pool(pgConfig({ unpooled: true }));
const client = await pool.connect();

try {
  await client.query('begin');
  await seedDatabase(client, process.env.SEED_ADMIN_PASSWORD);
  await client.query('commit');
  console.log('Admin account, settings and checklists are ready.');
} catch (error) {
  await client.query('rollback');
  console.error('Seed failed.', error);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
