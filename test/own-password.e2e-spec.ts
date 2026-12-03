import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, createTestContext, login, ORIGIN, sessionCookie, type TestContext } from './harness.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx?.close();
});

const change = (cookie: string, body: object) =>
  ctx.http().post(`${API}/auth/password`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
const signIn = (username: string, password: string) =>
  ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN).send({ username, password });
const me = (cookie: string) => ctx.http().get(`${API}/auth/me`).set('Cookie', cookie);

describe('POST /auth/password (own password)', () => {
  it.each([
    ['admin', 'admin', 'Admin@123'],
    ['cluster', 'rahul', 'Rahul@1234'],
    ['manager', 'anjali', 'Anjali@1234'],
    ['staff', 'nisha', 'Nisha@1234'],
  ])('%s can change theirs; other sessions end, this one stays', async (role, username, old) => {
    const here = sessionCookie(await signIn(username, old).expect(200));
    const other = sessionCookie(await signIn(username, old).expect(200));
    const before = (await ctx.db.query('select id, password_hash from users where username <> $1 order by id', [username])).rows;
    if (role !== 'admin') await ctx.db.query('delete from role_menus where role = $1', [role]); // menus do not matter
    await ctx.db.query('delete from settings_log');

    const res = await change(here, { currentPassword: old, newPassword: 'Brand@New1' }).expect(200);
    expect(res.body.data).toEqual({ ok: true });
    await me(here).expect(200);
    await me(other).expect(401);
    const log = (await ctx.db.query('select action, actor_id, subject_id, details from settings_log')).rows;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: 'password_changed', details: null });
    expect(log[0].actor_id).toBe(log[0].subject_id);

    await signIn(username, old).expect(401);
    await signIn(username, 'Brand@New1').expect(200);
    expect((await ctx.db.query('select id, password_hash from users where username <> $1 order by id', [username])).rows).toEqual(before);
  });

  it('refuses bad input and changes nothing', async () => {
    const cookie = await login(ctx, 'meera');
    const other = await login(ctx, 'meera');
    const hash = async () => (await ctx.db.query("select password_hash from users where id = 'm4'")).rows;
    const before = await hash();
    const good = 'Meera@1234';
    const wrong = await change(cookie, { currentPassword: 'Nope@1234', newPassword: 'Brand@New1' }).expect(400);
    expect(wrong.body.error).toMatchObject({ code: 'VALIDATION', message: 'That is not your current password.', details: { field: 'currentPassword' } });
    const same = await change(cookie, { currentPassword: good, newPassword: good }).expect(400);
    expect(same.body.error.details.field).toBe('newPassword');
    for (const body of [
      {},
      { currentPassword: good },
      { currentPassword: '', newPassword: 'Brand@New1' },
      { currentPassword: good, newPassword: 'weak' },
      { currentPassword: good, newPassword: `Aa1@${'x'.repeat(80)}` },
      { currentPassword: good, newPassword: 'Brand@New1', id: 'u_admin' },
      { currentPassword: { a: 1 }, newPassword: 'Brand@New1' },
    ]) {
      await change(cookie, body).expect(400);
    }
    expect(await hash()).toEqual(before);
    await me(cookie).expect(200);
    await me(other).expect(200);
  });

  it('needs a session and the app\'s own origin', async () => {
    const body = { currentPassword: 'Meera@1234', newPassword: 'Brand@New1' };
    await ctx.http().post(`${API}/auth/password`).set('Origin', ORIGIN).send(body).expect(401);
    const cookie = await login(ctx, 'meera');
    await ctx.http().post(`${API}/auth/password`).set('Origin', 'https://evil.example').set('Cookie', cookie).send(body).expect(403);
  });

  it('limits wrong guesses', async () => {
    const cookie = await login(ctx, 'meera');
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      statuses.push((await change(cookie, { currentPassword: `Nope@${i}`, newPassword: 'Brand@New1' })).status);
    }
    expect(statuses[0]).toBe(400);
    expect(statuses.at(-1)).toBe(429);
    await me(cookie).expect(200);
  });
});
