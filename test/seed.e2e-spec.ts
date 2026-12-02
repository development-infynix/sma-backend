import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { seedDatabase } from '../src/db/seed/seed.js';
import { createTestContext, type TestContext } from './harness.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx?.close();
});

/** Runs in a transaction that is always undone. */
async function scratch(work: (client: PoolClient) => Promise<void>) {
  const client = await ctx.db.connect();
  try {
    await client.query('begin');
    await work(client);
  } finally {
    await client.query('rollback');
    client.release();
  }
}
const count = async (client: PoolClient, table: string) =>
  (await client.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n;
const empty = async (client: PoolClient) => {
  for (const table of ['list_items', 'lists', 'settings', 'sessions']) await client.query(`delete from ${table}`);
  await client.query('update users set salon_id = null');
  await client.query('delete from salons');
  await client.query('delete from users');
};

describe('db:seed', () => {
  it('gives an empty database one admin, settings and checklists, and no other people or salons', async () => {
    await scratch(async (client) => {
      await empty(client);
      await seedDatabase(client, 'Fresh@1234');
      const users = await client.query('select username, role from users');
      expect(users.rows).toEqual([{ username: 'admin', role: 'admin' }]);
      expect(await count(client, 'salons')).toBe(0);
      expect(await count(client, 'lists')).toBe(6);
      expect(await count(client, 'list_items')).toBe(35);
      expect(await count(client, 'settings')).toBe(6);
    });
  });

  it('needs a proper admin password when there is no admin', async () => {
    await scratch(async (client) => {
      await empty(client);
      await expect(seedDatabase(client)).rejects.toThrow(/SEED_ADMIN_PASSWORD/);
      await expect(seedDatabase(client, 'weak')).rejects.toThrow(/SEED_ADMIN_PASSWORD needs/);
    });
  });

  it('changes nothing in a database that is already in use', async () => {
    await scratch(async (client) => {
      await client.query("update settings set value = '10:15' where key = 'open_time'");
      await client.query("update lists set name = 'Renamed' where id = 'uniform'");
      await client.query("delete from list_items where id = 'uniform-1'");
      const snapshot = async () => {
        const rows: unknown[] = [];
        for (const table of ['users', 'salons', 'settings', 'lists', 'list_items']) {
          rows.push((await client.query(`select * from ${table} order by 1`)).rows);
        }
        return rows;
      };
      const before = await snapshot();
      await seedDatabase(client, 'Other@1234');
      expect(await snapshot()).toEqual(before);
    });
  });
});
