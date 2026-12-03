import { Pool } from 'pg';
import { loadLocalEnv } from './load-env.js';
import { pgConfig } from './pg-config.js';
import { resetAdminPassword } from './reset-admin.js';

loadLocalEnv();

const pool = new Pool(pgConfig({ unpooled: true }));
const client = await pool.connect();

try {
  await client.query('begin');
  const username = await resetAdminPassword(client, process.env.ADMIN_NEW_PASSWORD);
  await client.query('commit');
  console.log(`Password changed for "${username}". They are signed out everywhere.`);
} catch (error) {
  await client.query('rollback');
  console.error('Admin password was not changed.', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
