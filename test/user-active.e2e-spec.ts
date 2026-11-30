import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, createTestContext, login, ORIGIN, PERSONAS, type TestContext } from './harness.js';

let ctx: TestContext;
let adminCookie: string;

beforeAll(async () => {
  ctx = await createTestContext();
  adminCookie = await login(ctx, 'admin');
});
afterAll(async () => {
  await ctx?.close();
});

type Salon = { id: string; managerId: string | null; clusterId: string | null };

const setActive = (id: string, body: object, cookie = adminCookie) =>
  ctx.http().patch(`${API}/users/${id}/active`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);

const signIn = (persona: keyof typeof PERSONAS) =>
  ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN)
    .send({ username: PERSONAS[persona].username, password: PERSONAS[persona].password });

const bootstrapSalons = async () => {
  const res = await ctx.http().get(`${API}/bootstrap`).set('Cookie', adminCookie).expect(200);
  return res.body.data.salons as Salon[];
};

describe('PATCH /users/:id/active', () => {
  it.each(['rahul', 'anjali'] as const)('BR-04 refuses %s (not admin) with 403 FORBIDDEN', async (persona) => {
    const cookie = await login(ctx, persona);
    const res = await setActive('m6', { active: false }, cookie);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('refuses a request without a session (401)', async () => {
    const res = await ctx.http().patch(`${API}/users/m6/active`).set('Origin', ORIGIN).send({ active: false });
    expect(res.status).toBe(401);
  });

  it.each([
    ['a missing flag', {}],
    ['a string flag', { active: 'no' }],
    ['an unknown field', { active: false, role: 'admin' }],
  ])('refuses %s with 400 VALIDATION', async (_case, body) => {
    const res = await setActive('m6', body).expect(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('refuses to deactivate the admin account', async () => {
    const res = await setActive('u_admin', { active: false }).expect(400);
    expect(res.body.error.message).toBe('The admin account cannot be deactivated.');
    expect((await signIn('admin')).status).toBe(200);
  });

  it('returns 404 NOT_FOUND for an unknown id', async () => {
    const res = await setActive('nobody', { active: false }).expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('BR-03 disabling signs the user out, blocks sign-in and frees their salon', async () => {
    const meeraCookie = await login(ctx, 'meera');
    const ownSalon = (await bootstrapSalons()).find((s) => s.managerId === 'm4')!;
    expect(ownSalon).toBeTruthy();

    const res = await setActive('m4', { active: false }).expect(200);
    expect(res.body.data).toMatchObject({ id: 'm4', active: false, salons: [] });

    // The open session is gone, and signing in again is refused.
    expect((await ctx.http().get(`${API}/auth/me`).set('Cookie', meeraCookie)).status).toBe(401);
    const again = await signIn('meera');
    expect(again.status).toBe(403);
    expect(again.body.error.code).toBe('ACCOUNT_DISABLED');
    const sessions = await ctx.db.query("select 1 from sessions where user_id = 'm4'");
    expect(sessions.rowCount).toBe(0);

    // Their salon now has no manager.
    expect((await bootstrapSalons()).find((s) => s.id === ownSalon.id)!.managerId).toBeNull();
  });

  it('enabling lets the user sign in again, without re-allocating the salon', async () => {
    const res = await setActive('m4', { active: true }).expect(200);
    expect(res.body.data).toMatchObject({ id: 'm4', active: true, salons: [] });
    expect((await signIn('meera')).status).toBe(200);
  });

  it('BR-03 disabling a cluster manager frees every salon they supervise', async () => {
    expect((await bootstrapSalons()).some((s) => s.clusterId === 'c1')).toBe(true);
    await setActive('c1', { active: false }).expect(200);
    expect((await bootstrapSalons()).some((s) => s.clusterId === 'c1')).toBe(false);
  });
});
