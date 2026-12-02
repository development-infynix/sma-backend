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

type UserRow = {
  id: string;
  name: string;
  role: string;
  username: string;
  email: string | null;
  phone: string | null;
  active: boolean;
  salons: Array<{ id: string; name: string }>;
};

const patch = (id: string, body: Record<string, unknown>, cookie = adminCookie) =>
  ctx.http().patch(`${API}/users/${id}`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);

const readUser = async (id: string) => {
  const res = await ctx.http().get(`${API}/users`).set('Cookie', adminCookie).expect(200);
  return (res.body.data as UserRow[]).find((user) => user.id === id)!;
};

describe('PATCH /users/:id', () => {
  it('BR-04 admin edits a user and the list reflects it', async () => {
    const res = await patch('m2', {
      name: '  Fathima Rasheed PK ',
      username: '  Fathima.R ',
      email: '  FATHIMA@Example.com ',
      phone: ' 98950 33002 ',
    }).expect(200);

    expect(res.body.data).toMatchObject({
      id: 'm2',
      name: 'Fathima Rasheed PK',
      role: 'manager',
      username: 'fathima.r',
      email: 'fathima@example.com',
      phone: '98950 33002',
      active: true,
    });

    const rows = await ctx.db.query<{ name: string; username: string; email: string; phone: string }>(
      "select name, username, email, phone from users where id = 'm2'",
    );
    expect(rows.rows[0]).toEqual({
      name: 'Fathima Rasheed PK',
      username: 'fathima.r',
      email: 'fathima@example.com',
      phone: '98950 33002',
    });
  });

  it('changes only the fields that are sent', async () => {
    const before = await readUser('m3');
    const res = await patch('m3', { name: 'Meera S' }).expect(200);

    expect(res.body.data).toMatchObject({
      name: 'Meera S',
      role: before.role,
      username: before.username,
      email: before.email,
      phone: before.phone,
    });
  });

  it('clears the email and phone when they are sent blank', async () => {
    const res = await patch('m3', { email: '', phone: '   ' }).expect(200);
    expect(res.body.data).toMatchObject({ email: null, phone: null });
  });

  it('refuses a taken username or email with 409 CONFLICT naming the field', async () => {
    const username = await patch('m3', { username: 'anjali' }).expect(409);
    expect(username.body.error).toMatchObject({
      code: 'CONFLICT',
      message: 'That username is taken.',
      details: { field: 'username' },
    });

    const email = await patch('m3', { email: 'anjali@example.com' }).expect(409);
    expect(email.body.error).toMatchObject({
      message: 'That email is already in use.',
      details: { field: 'email' },
    });

    // Keeping your own username is not a conflict.
    await patch('m3', { username: 'meera2', email: 'meera2@example.com' }).expect(200);
    await patch('m3', { username: 'meera2', email: 'meera2@example.com' }).expect(200);
  });

  it.each([
    [{ name: '   ' }, 'Enter a name.'],
    [{ username: 'a' }, 'Username must be 3–32 characters: letters, numbers, dot, dash or underscore.'],
    [{ username: 'has space' }, 'Username must be 3–32 characters: letters, numbers, dot, dash or underscore.'],
    [{ email: 'not-an-email' }, 'Enter a valid email address.'],
    [{ phone: '123456789012345678901' }, 'Phone must be 20 characters or fewer.'],
  ])('rejects %j with 400 VALIDATION', async (body, message) => {
    const res = await patch('m3', body).expect(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.details.message).toContain(message);
  });

  it('refuses unknown fields (no password, active or id smuggling)', async () => {
    const res = await patch('m3', { name: 'Meera', password: 'Hacked@1234', active: false, id: 'c1' })
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION');

    const row = await ctx.db.query<{ active: boolean }>("select active from users where id = 'm3'");
    expect(row.rows[0]!.active).toBe(true);
  });

  it('BR-03 changing a manager away from manager frees their salon', async () => {
    // Anjali (m1) runs Edappally (s1).
    const res = await patch('m1', { role: 'cluster' }).expect(200);
    expect(res.body.data).toMatchObject({ role: 'cluster', salons: [] });

    const salon = await ctx.db.query<{ manager_id: string | null }>(
      "select manager_id from salons where id = 's1'",
    );
    expect(salon.rows[0]!.manager_id).toBeNull();
  });

  it('BR-03 changing a cluster manager away from cluster frees their salons', async () => {
    // Rahul (c1) supervises s1..s3.
    const res = await patch('c1', { role: 'manager' }).expect(200);
    expect(res.body.data).toMatchObject({ role: 'manager', salons: [] });

    const salons = await ctx.db.query<{ count: string }>(
      "select count(*)::text as count from salons where cluster_id = 'c1'",
    );
    expect(salons.rows[0]!.count).toBe('0');
  });

  it('keeps the allocation when the role does not change', async () => {
    const res = await patch('m4', { role: 'manager', name: 'Meera Nair' }).expect(200);
    expect(res.body.data).toMatchObject({ role: 'manager' });
    expect((res.body.data as UserRow).salons.map((s) => s.id)).toEqual(['s4']);
  });

  it('refuses making anyone else an admin, or demoting the admin (one admin account)', async () => {
    const promote = await patch('m4', { role: 'admin' }).expect(400);
    expect(promote.body.error).toMatchObject({
      code: 'VALIDATION',
      message: 'There is only one admin account.',
      details: { field: 'role' },
    });

    const demote = await patch('u_admin', { role: 'cluster' }).expect(400);
    expect(demote.body.error.message).toBe('There is only one admin account.');
  });

  it('lets the admin edit their own details without changing the role', async () => {
    const res = await patch('u_admin', { name: 'Head Office', role: 'admin' }).expect(200);
    expect(res.body.data).toMatchObject({ id: 'u_admin', name: 'Head Office', role: 'admin' });
  });

  it('returns 404 NOT_FOUND for an unknown id', async () => {
    const res = await patch('nobody', { name: 'Ghost' }).expect(404);
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'That user no longer exists.' });
  });

  it.each(['rahul', 'anjali'] as const)('BR-04 refuses %s (not admin) with 403 FORBIDDEN', async (persona) => {
    const cookie = await login(ctx, persona);
    const res = await patch('m2', { name: 'Hijacked' }, cookie).expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');

    const row = await ctx.db.query<{ name: string }>("select name from users where id = 'm2'");
    expect(row.rows[0]!.name).not.toBe('Hijacked');
  });

  it('refuses a request without a session (401)', async () => {
    const res = await ctx.http().patch(`${API}/users/m2`).set('Origin', ORIGIN).send({ name: 'X' });
    expect(res.status).toBe(401);
  });

  it('never returns a password hash', async () => {
    const res = await patch('m4', { name: 'Meera Nair' }).expect(200);
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);
  });

  it('two edits at once both survive', async () => {
    const results = await Promise.all([
      patch('m9', { name: 'Both Saved' }),
      patch('m9', { phone: '90000 11111' }),
    ]);
    expect(results.map((res) => res.status)).toEqual([200, 200]);
    const row = await ctx.db.query("select name, phone from users where id = 'm9'");
    expect(row.rows[0]).toEqual({ name: 'Both Saved', phone: '90000 11111' });
  });

  it('refuses a NUL character with 400, not 500', async () => {
    const res = await patch('m9', { name: 'a\u0000b' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });
});
