import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

let ctx: TestContext;
let adminCookie: string;

beforeAll(async () => {
  ctx = await createTestContext();
  adminCookie = await login(ctx, 'admin');
});
afterAll(async () => {
  await ctx?.close();
});

const valid = {
  name: 'Priya Thomas',
  role: 'manager',
  username: 'priya',
  email: 'priya@example.com',
  phone: '98950 30001',
  password: 'Priya@1234',
};

const create = (body: Record<string, unknown>, cookie = adminCookie) =>
  ctx.http().post(`${API}/users`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);

describe('POST /users', () => {
  it('BR-04 admin creates a user, who then appears in the list and can sign in', async () => {
    const res = await create(valid).expect(201);
    expect(res.body.data).toMatchObject({
      name: 'Priya Thomas', role: 'manager', username: 'priya', email: 'priya@example.com',
      phone: '98950 30001', active: true, salons: [],
    });
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);

    const list = await ctx.http().get(`${API}/users`).set('Cookie', adminCookie).expect(200);
    expect((list.body.data as Array<{ username: string }>).map((u) => u.username)).toContain('priya');

    const signIn = await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN)
      .send({ username: 'priya', password: 'Priya@1234' });
    expect(signIn.status).toBe(200);
  });

  it('stores only a bcrypt hash of the password', async () => {
    const row = await ctx.db.query<{ password_hash: string }>(
      "select password_hash from users where username = 'priya'",
    );
    expect(row.rows[0]!.password_hash).toMatch(/^\$2[aby]\$10\$/);
  });

  it('trims and lower-cases the username and email, and stores blank optional fields as null', async () => {
    const res = await create({
      name: '  Ravi Das ', role: 'cluster', username: '  RaviD ', email: ' ', phone: '', password: 'Ravi@12345',
    }).expect(201);
    expect(res.body.data).toMatchObject({ name: 'Ravi Das', username: 'ravid', email: null, phone: null });
  });

  it('refuses a taken username with 409 CONFLICT naming the field', async () => {
    const res = await create({ ...valid, email: 'other@example.com' }).expect(409);
    expect(res.body.error).toMatchObject({ code: 'CONFLICT', message: 'That username is taken.' });
    expect(res.body.error.details).toEqual({ field: 'username' });
  });

  it('refuses an email already in use with 409 CONFLICT naming the field', async () => {
    const res = await create({ ...valid, username: 'priya2', email: 'PRIYA@example.com' }).expect(409);
    expect(res.body.error).toMatchObject({ code: 'CONFLICT', message: 'That email is already in use.' });
    expect(res.body.error.details).toEqual({ field: 'email' });
  });

  it.each([
    ['a weak password', { password: 'priya123' }, /Password needs/],
    ['a bad email', { email: 'not-an-email' }, /valid email/],
    ['a bad username', { username: 'p' }, /Username must be/],
    ['an unknown role', { role: 'owner' }, /Choose cluster manager, salon manager, staff or HR/],
    ['a second admin', { role: 'admin' }, /only one admin account/],
    ['a missing name', { name: '' }, /Enter a name/],
  ])('refuses %s with 400 VALIDATION and a readable message', async (_case, change, message) => {
    const res = await create({ ...valid, username: 'fresh', email: 'fresh@example.com', ...change }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(JSON.stringify(res.body.error.details)).toMatch(message);
  });

  it('refuses unknown fields (no smuggling active=false or an id)', async () => {
    const res = await create({ ...valid, username: 'x123', email: 'x@example.com', id: 'u_hack' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it.each(['rahul', 'anjali'] as const)('BR-04 refuses %s (not admin) with 403 FORBIDDEN', async (persona) => {
    const cookie = await login(ctx, persona);
    const res = await create({ ...valid, username: `by${persona}`, email: `by${persona}@example.com` }, cookie);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('refuses a request without a session (401)', async () => {
    const res = await ctx.http().post(`${API}/users`).set('Origin', ORIGIN).send(valid);
    expect(res.status).toBe(401);
  });
});
