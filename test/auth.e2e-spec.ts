import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { hashSessionToken } from '../src/auth/cookie.js';
import { API, createTestContext, login, ORIGIN, PERSONAS, sessionCookie, type TestContext } from './harness.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx?.close();
});
afterEach(async () => {
  await ctx.db.query('update users set active = true');
});

const token = (cookie: string) => cookie.slice('sm_session='.length);
const sessionRows = async (userId: string) =>
  (await ctx.db.query('select id from sessions where user_id = $1', [userId])).rowCount;
const me = (cookie?: string) => {
  const req = ctx.http().get(`${API}/auth/me`);
  return cookie ? req.set('Cookie', cookie) : req;
};

describe('M2 login', () => {
  it('signs in with correct credentials, returns the actor and stores only the token hash', async () => {
    const res = await ctx
      .http()
      .post(`${API}/auth/login`)
      .set('Origin', ORIGIN)
      .send({ username: 'anjali', password: PERSONAS.anjali.password })
      .expect(200);

    expect(res.body.data.user).toMatchObject({ id: 'm1', role: 'manager', salonIds: ['s1'] });
    const cookie = sessionCookie(res);
    const stored = await ctx.db.query('select id from sessions where user_id = $1', ['m1']);
    expect(stored.rows.map((r) => r.id)).toContain(hashSessionToken(token(cookie)));
    expect(stored.rows.map((r) => r.id)).not.toContain(token(cookie));
  });

  it('sets an HttpOnly, SameSite=Lax, 12-hour session cookie', async () => {
    const res = await ctx
      .http()
      .post(`${API}/auth/login`)
      .set('Origin', ORIGIN)
      .send({ username: 'admin', password: PERSONAS.admin.password })
      .expect(200);
    const header = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('sm_session='))!;
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Lax');
    expect(header).toContain('Path=/');
    expect(header).toContain('Max-Age=604800');
  });

  it.each(['Anjali', 'ANJALI', '  anjali '])('ignores case and spaces in the username (%j)', async (username) => {
    const res = await ctx
      .http()
      .post(`${API}/auth/login`)
      .set('Origin', ORIGIN)
      .send({ username, password: PERSONAS.anjali.password })
      .expect(200);
    expect(res.body.data.user.id).toBe('m1');
  });

  it('signs in an account whose stored username has capitals', async () => {
    await ctx.db.query("update users set username = 'Meera' where id = 'm4'");
    try {
      await login(ctx, 'meera');
    } finally {
      await ctx.db.query("update users set username = 'meera' where id = 'm4'");
    }
  });

  it('rejects a wrong password with a generic 401', async () => {
    const res = await ctx
      .http()
      .post(`${API}/auth/login`)
      .set('Origin', ORIGIN)
      .send({ username: 'admin', password: 'Wrong@0000' })
      .expect(401);
    expect(res.body.error).toMatchObject({ code: 'UNAUTHORIZED', message: 'Username or password is incorrect.' });
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('answers an unknown username exactly like a wrong password', async () => {
    const wrong = await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN)
      .send({ username: 'admin', password: 'Wrong@0000' });
    const unknown = await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN)
      .send({ username: 'nobody', password: 'Wrong@0000' });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.code).toBe(wrong.body.error.code);
    expect(unknown.body.error.message).toBe(wrong.body.error.message);
  });

  it('BR-03 refuses a disabled user with ACCOUNT_DISABLED and creates no session', async () => {
    await ctx.db.query('update users set active = false where id = $1', [PERSONAS.meera.id]);
    const before = await sessionRows(PERSONAS.meera.id);

    const res = await ctx
      .http()
      .post(`${API}/auth/login`)
      .set('Origin', ORIGIN)
      .send({ username: 'meera', password: PERSONAS.meera.password })
      .expect(403);

    expect(res.body.error.code).toBe('ACCOUNT_DISABLED');
    expect(await sessionRows(PERSONAS.meera.id)).toBe(before);
  });

  it('BR-03 a wrong password on a disabled account looks like any wrong password', async () => {
    await ctx.db.query('update users set active = false where id = $1', [PERSONAS.meera.id]);
    const res = await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN)
      .send({ username: 'meera', password: 'Wrong@0000' }).expect(401);
    expect(res.body.error.message).toBe('Username or password is incorrect.');
  });

  it('limits failed sign-ins per address with 429 RATE_LIMITED, but never successful ones', async () => {
    const attempt = (password: string, ip: string) =>
      ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN).set('X-Forwarded-For', ip)
        .send({ username: 'rahul', password });
    for (let i = 0; i < 12; i += 1) await attempt(PERSONAS.rahul.password, '10.0.0.1').expect(200);
    for (let i = 0; i < 10; i += 1) await attempt('Wrong@0000', '10.0.0.2').expect(401);
    const blocked = await attempt(PERSONAS.rahul.password, '10.0.0.2').expect(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    await attempt(PERSONAS.rahul.password, '10.0.0.3').expect(200);
  });

  it('validates the body: empty credentials are a 400 VALIDATION error', async () => {
    const res = await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN).send({}).expect(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('refuses sign-in from an origin outside CORS_ORIGINS, and with no origin at all', async () => {
    const body = { username: 'admin', password: PERSONAS.admin.password };
    const foreign = await ctx.http().post(`${API}/auth/login`).set('Origin', 'https://evil.example').send(body);
    const missing = await ctx.http().post(`${API}/auth/login`).send(body);
    expect(foreign.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(foreign.body.error.code).toBe('FORBIDDEN');
  });
});

describe('M2 sessions', () => {
  it('keeps the session across requests (a refresh stays signed in)', async () => {
    const cookie = await login(ctx, 'rahul');
    await me(cookie).expect(200);
    const again = await me(cookie).expect(200);
    expect(again.body.data.id).toBe('c1');
  });

  it('logout revokes the session server-side: the old cookie no longer works', async () => {
    const cookie = await login(ctx, 'anjali');
    const res = await ctx.http().post(`${API}/auth/logout`).set('Origin', ORIGIN).set('Cookie', cookie).send({}).expect(200);

    const cleared = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('sm_session='))!;
    expect(cleared).toContain('Max-Age=0');
    const gone = await ctx.db.query('select 1 from sessions where id = $1', [hashSessionToken(token(cookie))]);
    expect(gone.rowCount).toBe(0);
    await me(cookie).expect(401);
  });

  it('an expired session gets 401 and its row is deleted', async () => {
    const cookie = await login(ctx, 'admin');
    const id = hashSessionToken(token(cookie));
    await ctx.db.query(`update sessions set expires_at = now() - interval '1 minute' where id = $1`, [id]);

    await me(cookie).expect(401);
    expect((await ctx.db.query('select 1 from sessions where id = $1', [id])).rowCount).toBe(0);
  });

  it('a session lasts a week: idle for days it still works, past a week from sign-in it gets 401', async () => {
    const cookie = await login(ctx, 'admin');
    const id = hashSessionToken(token(cookie));
    await ctx.db.query(`update sessions set last_seen_at = now() - interval '3 days' where id = $1`, [id]);
    await me(cookie).expect(200);
    await ctx.db.query(`update sessions set created_at = now() - interval '7 days 1 minute' where id = $1`, [id]);
    await me(cookie).expect(401);
  });

  it('BR-03 a disabled user\'s live session gets 401 and the row is deleted', async () => {
    const cookie = await login(ctx, 'meera');
    const id = hashSessionToken(token(cookie));
    await me(cookie).expect(200);

    await ctx.db.query('update users set active = false where id = $1', [PERSONAS.meera.id]);
    await me(cookie).expect(401);
    expect((await ctx.db.query('select 1 from sessions where id = $1', [id])).rowCount).toBe(0);
  });

  it('a forged cookie gets 401', async () => {
    await me('sm_session=not-a-real-token').expect(401);
  });
});
