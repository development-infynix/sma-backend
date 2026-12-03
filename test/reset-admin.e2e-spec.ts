import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { resetAdminPassword } from '../src/db/reset-admin.js';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx?.close();
});

async function inTransaction(end: 'commit' | 'rollback', work: (client: PoolClient) => Promise<void>) {
  const client = await ctx.db.connect();
  try {
    await client.query('begin');
    await work(client);
    await client.query(end);
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}
const signIn = (username: string, password: string) =>
  ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN).send({ username, password });
const others = async () =>
  (await ctx.db.query("select id, password_hash, active from users where role <> 'admin' order by id")).rows;

describe('admin:reset-password', () => {
  it.each([undefined, '', 'weak', 'x'.repeat(80)])('refuses %j as a password and changes nothing', async (password) => {
    const before = (await ctx.db.query('select * from users order by id')).rows;
    await expect(inTransaction('commit', async (client) => {
      await resetAdminPassword(client, password);
    })).rejects.toThrow(/ADMIN_NEW_PASSWORD/);
    expect((await ctx.db.query('select * from users order by id')).rows).toEqual(before);
  });

  it('refuses when there is not exactly one admin', async () => {
    await inTransaction('rollback', async (client) => {
      await client.query("update users set role = 'admin' where id = 'c1'");
      await expect(resetAdminPassword(client, 'Fresh@1234')).rejects.toThrow(/found 2/);
      await client.query("update users set role = 'cluster' where role = 'admin'");
      await expect(resetAdminPassword(client, 'Fresh@1234')).rejects.toThrow(/found 0/);
    });
  });

  it('lets a locked-out, disabled admin back in and leaves everyone else alone', async () => {
    const cookie = await login(ctx, 'admin');
    const manager = await login(ctx, 'anjali');
    const before = await others();
    await ctx.db.query("update users set active = false where role = 'admin'");

    await inTransaction('commit', async (client) => {
      expect(await resetAdminPassword(client, 'Fresh@1234')).toBe('admin');
    });

    await ctx.http().get(`${API}/auth/me`).set('Cookie', cookie).expect(401);
    await ctx.http().get(`${API}/auth/me`).set('Cookie', manager).expect(200);
    await signIn('admin', 'Admin@123').expect(401);
    await signIn('admin', 'Fresh@1234').expect(200);
    expect(await others()).toEqual(before);

    const log = (await ctx.db.query("select * from settings_log where action = 'password_changed'")).rows;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actor_name: 'Server command', subject_id: 'u_admin' });
    expect(JSON.stringify(log)).not.toContain('Fresh@1234');
    const seen = await ctx.http().get(`${API}/settings/logs`).set('Cookie', manager).expect(200);
    expect(JSON.stringify(seen.body)).not.toContain('Server command');
  });
});
