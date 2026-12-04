import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, createTestContext, login, type Persona, type TestContext } from './harness.js';

let ctx: TestContext;
const byText = (a: string, b: string) => a.localeCompare(b);

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx?.close();
});

// scope.md M2: scopeSalonIds for each seeded persona (admin = 5, c1 = 3, m1 = 1, m6 = 0).
const cases: Array<[Persona, string, string[]]> = [
  ['admin', 'admin', ['s1', 's2', 's3', 's4', 's5']],
  ['rahul', 'cluster', ['s1', 's2', 's3']],
  ['anjali', 'manager', ['s1']],
  ['sneha', 'manager', []],
  ['nisha', 'staff', ['s1']],
];

describe('BR-01 each persona resolves to exactly their scope', () => {
  it.each(cases)('%s (%s) sees %j', async (persona, role, salonIds) => {
    const cookie = await login(ctx, persona);
    const res = await ctx.http().get(`${API}/auth/me`).set('Cookie', cookie).expect(200);

    expect(res.body.data.role).toBe(role);
    expect([...res.body.data.salonIds].sort(byText)).toEqual(salonIds);
    expect([...res.body.data.clusterSalonIds].sort(byText)).toEqual(role === 'cluster' ? salonIds : []);
  });

  it.each(cases)('BR-01 bootstrap for %s returns only salons in scope', async (persona, _role, salonIds) => {
    const cookie = await login(ctx, persona);
    const res = await ctx.http().get(`${API}/bootstrap`).set('Cookie', cookie).expect(200);
    const ids = (res.body.data.salons as Array<{ id: string }>).map((s) => s.id).sort(byText);
    expect(ids).toEqual(salonIds);
  });

  it('an unallocated manager (sneha) bootstraps cleanly with no salons, not an error', async () => {
    const cookie = await login(ctx, 'sneha');
    const res = await ctx.http().get(`${API}/bootstrap`).set('Cookie', cookie).expect(200);
    expect(res.body.data.user).toMatchObject({ id: 'm6', role: 'manager', salonIds: [] });
    expect(res.body.data.salons).toEqual([]);
  });

  it('staff bootstrap carries no settings or checklists', async () => {
    const cookie = await login(ctx, 'nisha');
    const res = await ctx.http().get(`${API}/bootstrap`).set('Cookie', cookie).expect(200);
    expect(res.body.data.settings).toEqual({});
    expect(res.body.data.checklists).toEqual({ day: [], closing: null, deepclean: null });
  });

  it('gap 17: a role with the Checklists menu off gets no checklists in bootstrap', async () => {
    const cookie = await login(ctx, 'anjali');
    const on = await ctx.http().get(`${API}/bootstrap`).set('Cookie', cookie).expect(200);
    expect(on.body.data.checklists.day.length).toBeGreaterThan(0);
    await ctx.db.query("delete from role_menus where role = 'manager' and menu = 'checklists'");
    try {
      const off = await ctx.http().get(`${API}/bootstrap`).set('Cookie', cookie).expect(200);
      expect(off.body.data.checklists).toEqual({ day: [], closing: null, deepclean: null });
    } finally {
      await ctx.db.query("insert into role_menus (role, menu) values ('manager', 'checklists') on conflict do nothing");
    }
  });

  it('a manager allocated to a new salon sees it on the next request (scope is re-read live)', async () => {
    const cookie = await login(ctx, 'sneha');
    await ctx.db.query(`update salons set manager_id = 'm6' where id = 's5'`);
    try {
      const res = await ctx.http().get(`${API}/auth/me`).set('Cookie', cookie).expect(200);
      expect(res.body.data.salonIds).toEqual(['s5']);
    } finally {
      await ctx.db.query(`update salons set manager_id = 'm5' where id = 's5'`);
    }
  });
});

describe('§11.2 query budget', () => {
  it.each(['admin', 'anjali'] as Persona[])('GET /bootstrap as %s uses at most 3 SQL statements', async (persona) => {
    const cookie = await login(ctx, persona);
    ctx.queries.reset();
    await ctx.http().get(`${API}/bootstrap`).set('Cookie', cookie).expect(200);
    expect(ctx.queries.count).toBeLessThanOrEqual(3);
  });
});
