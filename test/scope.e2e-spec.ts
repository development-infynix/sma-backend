import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, createTestContext, ORIGIN, type TestContext } from './harness.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx?.close();
});

// Every protected route from scope.md §6.2 that exists so far. Add each new route here.
const protectedRoutes: Array<['GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', string]> = [
  ['GET', '/auth/me'],
  ['GET', '/bootstrap'],
  ['GET', '/users'],
  ['POST', '/users'],
  ['PATCH', '/users/m1'],
  ['PATCH', '/users/m1/active'],
  ['PATCH', '/users/m1/password'],
  ['POST', '/salons'],
  ['PATCH', '/salons/s1'],
  ['DELETE', '/salons/s1'],
  ['GET', '/settings/logs'],
  ['GET', '/checklists'],
  ['GET', '/checklists/config'],
  ['PUT', '/checklists/config'],
  ['POST', '/checklists'],
  ['PUT', '/checklists/order'],
  ['PATCH', '/checklists/uniform'],
  ['DELETE', '/checklists/uniform'],
  ['POST', '/checklists/uniform/items'],
  ['PUT', '/checklists/uniform/order'],
  ['PATCH', '/checklists/items/uniform-1'],
  ['DELETE', '/checklists/items/uniform-1'],
  ['GET', '/records'],
  ['GET', '/records/s1/2026-12-01'],
  ['PATCH', '/records/s1/2026-12-01/items'],
  ['PATCH', '/records/s1/2026-12-01/items/uniform-1'],
  ['POST', '/records/s1/2026-12-01/lists/uniform/submit'],
  ['POST', '/records/s1/2026-12-01/approve'],
  ['GET', '/permissions'],
  ['PUT', '/permissions/staff'],
  ['POST', '/auth/password'],
  ['POST', '/auth/logout'],
];

function call(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, cookie?: string) {
  const req =
    method === 'GET'
      ? ctx.http().get(API + path)
      : method === 'DELETE'
        ? ctx.http().delete(API + path).set('Origin', ORIGIN)
        : method === 'PUT'
        ? ctx.http().put(API + path).set('Origin', ORIGIN).send({})
        : method === 'PATCH'
        ? ctx.http().patch(API + path).set('Origin', ORIGIN).send({})
        : ctx.http().post(API + path).set('Origin', ORIGIN).send({});
  return cookie ? req.set('Cookie', cookie) : req;
}

describe('BR-01 protected routes refuse requests without a valid session', () => {
  describe.each(protectedRoutes)('%s %s', (method, path) => {
    it('returns 401 UNAUTHORIZED with no cookie', async () => {
      const res = await call(method, path).expect(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('returns 401 with a forged cookie', async () => {
      await call(method, path, 'sm_session=forged').expect(401);
    });
  });
});

describe('public routes stay reachable without a session', () => {
  it('GET /health answers 200', async () => {
    const res = await ctx.http().get(`${API}/health`).expect(200);
    expect(res.body).toEqual({ data: { ok: true } });
  });

  it('POST /auth/login is reachable (fails on credentials, not on the session)', async () => {
    const res = await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN)
      .send({ username: 'nobody', password: 'Wrong@0000' }).expect(401);
    expect(res.body.error.message).toBe('Username or password is incorrect.');
  });
});

describe('BR-01 out-of-scope salon ids', () => {
  // Needs the first route that takes a :salonId (M3 salons / M4 records).
  it.todo('cluster and manager get 403 OUT_OF_SCOPE (not NOT_FOUND) for a foreign salon id');
});
