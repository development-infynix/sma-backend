import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, createTestContext, login, ORIGIN, PERSONAS, sessionCookie, type TestContext } from './harness.js';

let ctx: TestContext;
let adminCookie: string;

beforeAll(async () => {
  ctx = await createTestContext();
  adminCookie = await login(ctx, 'admin');
});
afterAll(async () => {
  await ctx?.close();
});

const setPassword = (id: string, body: object, cookie = adminCookie) =>
  ctx.http().patch(`${API}/users/${id}/password`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);

const signIn = (username: string, password: string) =>
  ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN).send({ username, password });

describe('PATCH /users/:id/password', () => {
  it.each(['rahul', 'anjali'] as const)('BR-04 refuses %s (not admin) with 403 FORBIDDEN', async (persona) => {
    const cookie = await login(ctx, persona);
    const res = await setPassword('m6', { password: 'Fresh@2026' }, cookie);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('refuses a request without a session (401)', async () => {
    const res = await ctx.http().patch(`${API}/users/m6/password`).set('Origin', ORIGIN)
      .send({ password: 'Fresh@2026' });
    expect(res.status).toBe(401);
  });

  it.each([
    ['a weak password', { password: 'fresh2026' }, /Password needs/],
    ['a missing password', {}, /Password needs|string/],
    ['an unknown field', { password: 'Fresh@2026', active: false }, /active/],
  ])('refuses %s with 400 VALIDATION', async (_case, body, message) => {
    const res = await setPassword('m6', body).expect(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(JSON.stringify(res.body.error.details)).toMatch(message);
  });

  it('returns 404 NOT_FOUND for an unknown id', async () => {
    const res = await setPassword('nobody', { password: 'Fresh@2026' }).expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('sets the new password: the old one stops working, the new one signs in', async () => {
    const { username, password } = PERSONAS.meera;
    const res = await setPassword('m4', { password: 'Meera@2026!' }).expect(200);
    expect(res.body.data).toEqual({ id: 'm4' });
    expect(JSON.stringify(res.body)).not.toMatch(/hash/i);

    expect((await signIn(username, password)).status).toBe(401);
    expect((await signIn(username, 'Meera@2026!')).status).toBe(200);

    const row = await ctx.db.query<{ password_hash: string }>("select password_hash from users where id = 'm4'");
    expect(row.rows[0]!.password_hash).toMatch(/^\$2[aby]\$10\$/);
  });

  it('signs the user out of every open session', async () => {
    const before = await signIn('meera', 'Meera@2026!');
    const cookie = sessionCookie(before);
    expect((await ctx.http().get(`${API}/auth/me`).set('Cookie', cookie)).status).toBe(200);

    await setPassword('m4', { password: 'Meera@2027!' }).expect(200);
    expect((await ctx.http().get(`${API}/auth/me`).set('Cookie', cookie)).status).toBe(401);
    const left = await ctx.db.query("select 1 from sessions where user_id = 'm4'");
    expect(left.rowCount).toBe(0);
  });

  it('keeps the admin signed in when they change their own password, but ends their other sessions', async () => {
    const otherAdmin = await login(ctx, 'admin');
    await setPassword('u_admin', { password: 'Admin@2026!' }).expect(200);

    expect((await ctx.http().get(`${API}/auth/me`).set('Cookie', adminCookie)).status).toBe(200);
    expect((await ctx.http().get(`${API}/auth/me`).set('Cookie', otherAdmin)).status).toBe(401);
    expect((await signIn('admin', 'Admin@2026!')).status).toBe(200);
  });
});
