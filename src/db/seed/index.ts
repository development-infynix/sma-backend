import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { passwordProblems } from '../../auth/password-policy.js';
import { pgConfig } from '../pg-config.js';
import { demoLists, demoSalons, demoSettings, demoUsers } from './fixture.js';

if (!process.env.DATABASE_URL_UNPOOLED) {
  process.loadEnvFile();
}

function todayInKolkata(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function dateOffset(date: string, days: number): string {
  const utcDate = new Date(`${date}T00:00:00.000Z`);
  utcDate.setUTCDate(utcDate.getUTCDate() + days);
  return utcDate.toISOString().slice(0, 10);
}

const pool = new Pool(pgConfig({ unpooled: true }));
const client = await pool.connect();

try {
  await client.query('begin');

  for (const user of demoUsers) {
    const problems = passwordProblems(user.password);
    if (problems.length > 0) {
      throw new Error(`Seed password for "${user.username}" needs ${problems.join(', ')}.`);
    }

    const existing = await client.query<{ password_hash: string }>(
      'select password_hash from users where id = $1',
      [user.id],
    );
    const current = existing.rows[0];

    if (!current) {
      await client.query(
        `insert into users (id, name, role, username, password_hash, phone)
         values ($1, $2, $3, $4, $5, $6)`,
        [user.id, user.name, user.role, user.username, await bcrypt.hash(user.password, 10), user.phone],
      );
    } else if (!(await bcrypt.compare(user.password, current.password_hash))) {
      // The fixture password changed: store the new hash and end that user's sessions.
      await client.query('update users set password_hash = $2 where id = $1', [
        user.id,
        await bcrypt.hash(user.password, 10),
      ]);
      await client.query('delete from sessions where user_id = $1', [user.id]);
      console.log(`Password updated for ${user.username}; existing sessions ended.`);
    }
  }

  for (const salon of demoSalons) {
    await client.query(
      `insert into salons (id, name, location, code, manager_id, cluster_id)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (id) do update set
         name = excluded.name,
         location = excluded.location,
         code = excluded.code,
         manager_id = excluded.manager_id,
         cluster_id = excluded.cluster_id`,
      [salon.id, salon.name, salon.location, salon.code, salon.managerId, salon.clusterId],
    );
  }

  for (const [key, value] of demoSettings) {
    await client.query(
      `insert into settings (key, value) values ($1, $2)
       on conflict (key) do update set value = excluded.value`,
      [key, value],
    );
  }
  await client.query(
    `insert into settings (key, value) values ('dc_start', $1)
     on conflict (key) do update set value = excluded.value`,
    [dateOffset(todayInKolkata(), -26)],
  );

  for (const list of demoLists) {
    await client.query(
      `insert into lists (id, kind, name, sort)
       values ($1, $2, $3, $4)
       on conflict (id) do update set kind = excluded.kind, name = excluded.name, sort = excluded.sort`,
      [list.id, list.kind, list.name, list.sort],
    );

    for (const [index, itemText] of list.items.entries()) {
      await client.query(
        `insert into list_items (id, list_id, text, sort)
         values ($1, $2, $3, $4)
         on conflict (id) do update set text = excluded.text, sort = excluded.sort`,
        [`${list.id}-${index + 1}`, list.id, itemText, index + 1],
      );
    }
  }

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
