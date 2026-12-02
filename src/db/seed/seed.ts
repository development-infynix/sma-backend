import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { ClientBase } from 'pg';
import { passwordProblems } from '../../auth/password-policy.js';
import { defaultLists, defaultSettings } from './fixture.js';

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

/**
 * Prepares a new installation: the one admin account, settings and checklists. It only
 * adds what is missing, so it never changes a database that is already in use. Runs inside
 * the caller's transaction. Shared by `npm run db:seed` and the integration test harness.
 */
export async function seedDatabase(client: ClientBase, adminPassword?: string): Promise<void> {
  const admin = await client.query("select 1 from users where role = 'admin' limit 1");
  if (admin.rowCount === 0) {
    if (!adminPassword) {
      throw new Error('There is no admin account yet. Set SEED_ADMIN_PASSWORD to create one.');
    }
    const problems = passwordProblems(adminPassword);
    if (problems.length > 0) throw new Error(`SEED_ADMIN_PASSWORD needs ${problems.join(', ')}.`);
    await client.query(
      `insert into users (id, name, role, username, password_hash)
       values ($1, 'Head Office Admin', 'admin', 'admin', $2)`,
      [randomUUID(), await bcrypt.hash(adminPassword, 10)],
    );
  }

  for (const [key, value] of defaultSettings) {
    await client.query(
      `insert into settings (key, value) values ($1, $2)
       on conflict (key) do nothing`,
      [key, value],
    );
  }
  await client.query(
    `insert into settings (key, value) values ('dc_start', $1)
     on conflict (key) do nothing`,
    [dateOffset(todayInKolkata(), -26)],
  );

  for (const list of defaultLists) {
    const added = await client.query(
      `insert into lists (id, kind, name, sort)
       values ($1, $2, $3, $4)
       on conflict (id) do nothing`,
      [list.id, list.kind, list.name, list.sort],
    );

    // An existing list is left exactly as it is, including items removed from it.
    if (added.rowCount === 0) continue;

    for (const [index, itemText] of list.items.entries()) {
      await client.query(
        `insert into list_items (id, list_id, text, sort)
         values ($1, $2, $3, $4)
         on conflict (id) do nothing`,
        [`${list.id}-${index + 1}`, list.id, itemText, index + 1],
      );
    }
  }
}
