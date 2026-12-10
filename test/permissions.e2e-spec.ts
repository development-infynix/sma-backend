import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

const DEFAULTS = {
  cluster: ['dashboard', 'sales', 'clients', 'calendar', 'deepclean', 'contests', 'approvals', 'incentives', 'checklists', 'sales:targets', 'sales:payments'],
  manager: ['sales', 'clients', 'calendar', 'deepclean', 'contests', 'history', 'staff', 'checklists', 'sales:targets', 'sales:payments'],
  staff: ['calendar'],
  hr: ['leaves'],
};

let ctx: TestContext;
let admin: string;
let cluster: string;
let manager: string;
let staff: string;

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx, 'admin');
  cluster = await login(ctx, 'rahul');
  manager = await login(ctx, 'anjali');
  staff = await login(ctx, 'nisha');
});
afterAll(async () => {
  await ctx?.close();
});
beforeEach(async () => {
  for (const [role, menus] of Object.entries(DEFAULTS)) await save(role, menus).expect(200);
  await ctx.db.query('delete from settings_log');
});

const get = (path: string, cookie: string) => ctx.http().get(API + path).set('Cookie', cookie);
const save = (role: string, menus: unknown, cookie = admin) =>
  ctx.http().put(`${API}/permissions/${role}`).set('Origin', ORIGIN).set('Cookie', cookie).send({ menus });

describe('BR-42 menu permissions', () => {
  it('start as the menus each role had, in the migration', async () => {
    const rows = await ctx.db.query<{ role: string; n: number }>('select role, count(*)::int as n from role_menus group by role order by role');
    expect(rows.rows).toEqual([{ role: 'cluster', n: 11 }, { role: 'hr', n: 1 }, { role: 'manager', n: 10 }, { role: 'staff', n: 1 }]);
    expect((await get('/permissions', admin).expect(200)).body.data).toEqual(DEFAULTS);
  });

  it('only admin reads or changes them', async () => {
    for (const cookie of [cluster, manager, staff]) {
      expect((await get('/permissions', cookie).expect(403)).body.error.code).toBe('FORBIDDEN');
      await save('staff', ['calendar', 'dashboard'], cookie).expect(403);
    }
    expect((await get('/permissions', admin)).body.data).toEqual(DEFAULTS);
  });

  it.each([
    ['admin', ['calendar']],
    ['nobody', ['calendar']],
    ['manager', []],
    ['manager', ['settings']],
    ['manager', ['calendar', 'calendar']],
    ['manager', 'calendar'],
    ['manager', undefined],
    ['staff', ['calendar', 'staff']],
    ['staff', ['calendar', 'salons']],
    ['staff', ['calendar', 'checklists']],
    ['staff', ['sales:targets']],
    ['manager', ['sales']],
    ['manager', ['sales:payments']],
  ])('refuses %s %j and changes nothing', async (role, menus) => {
    await save(role, menus).expect(400);
    expect((await get('/permissions', admin)).body.data).toEqual(DEFAULTS);
  });

  it('refuses extra fields', async () => {
    await ctx.http().put(`${API}/permissions/staff`).set('Origin', ORIGIN).set('Cookie', admin).send({ menus: ['calendar'], role: 'admin' }).expect(400);
  });

  it('are part of the signed-in person, and change on the next request', async () => {
    expect((await get('/auth/me', manager)).body.data.menus).toEqual(DEFAULTS.manager);
    expect((await get('/auth/me', admin)).body.data.menus).toEqual([]);
    const saved = await save('manager', ['reports', 'sales', 'sales:payments']).expect(200);
    expect(saved.body.data).toEqual(['sales', 'reports', 'sales:payments']);
    expect((await get('/auth/me', manager)).body.data.menus).toEqual(['sales', 'reports', 'sales:payments']);
    expect((await get('/bootstrap', manager)).body.data.user.menus).toEqual(['sales', 'reports', 'sales:payments']);
    const signedIn = await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN).send({ username: 'anjali', password: 'Anjali@1234' }).expect(200);
    expect(signedIn.body.data.user.menus).toEqual(['sales', 'reports', 'sales:payments']);
    expect((await get('/auth/me', cluster)).body.data.menus).toEqual(DEFAULTS.cluster);
  });

  it('with Staff off, salon managers cannot use accounts or the log', async () => {
    await save('manager', ['sales', 'sales:payments']).expect(200);
    expect((await get('/users', manager).expect(403)).body.error.message).toBe('You do not have access to this menu.');
    await get('/settings/logs', manager).expect(403);
    const write = (method: 'post' | 'patch', path: string, body: object) =>
      ctx.http()[method](API + path).set('Origin', ORIGIN).set('Cookie', manager).send(body);
    await write('post', '/users', { name: 'X', role: 'staff', username: 'blocked', password: 'Staff@1234' }).expect(403);
    await write('patch', '/users/st1', { name: 'X' }).expect(403);
    await write('patch', '/users/st1/active', { active: false }).expect(403);
    await write('patch', '/users/st1/password', { password: 'Staff@1234' }).expect(403);
    await get('/users', cluster).expect(200);
    await get('/users', admin).expect(200);
    await get('/settings/logs', staff).expect(200);
    await get('/bootstrap', manager).expect(200);
  });

  it('cluster managers keep their hard-coded Settings access without the removed menu', async () => {
    await save('cluster', ['dashboard']).expect(200);
    await get('/users', cluster).expect(200);
    await get('/settings/logs', cluster).expect(200);
  });

  it('Staff alone is enough, and never widens scope or account rules', async () => {
    const before = (await get('/users', manager).expect(200)).body.data;
    await save('manager', ['staff']).expect(200);
    await get('/settings/logs', manager).expect(200);
    expect((await get('/users', manager).expect(200)).body.data).toEqual(before);
    await ctx.http().patch(`${API}/users/st2`).set('Origin', ORIGIN).set('Cookie', manager).send({ name: 'X' }).expect(403);
    await ctx.http().patch(`${API}/salons/s1`).set('Origin', ORIGIN).set('Cookie', manager).send({ name: 'X' }).expect(403);
  });

  it('every menu on gives staff no account access', async () => {
    await save('staff', ['dashboard', 'sales', 'sales:payments', 'approvals', 'incentives']).expect(200);
    await get('/users', staff).expect(403);
    await get('/permissions', staff).expect(403);
  });

  it('are logged for admin only, and not when nothing changed', async () => {
    await save('staff', ['calendar']).expect(200);
    await save('staff', ['calendar', 'contests']).expect(200);
    const items = (await get('/settings/logs', admin)).body.data.items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      action: 'permissions_changed',
      subjectName: 'staff',
      byMe: true,
      changes: [{ field: 'menusOn', to: 'contests' }],
    });
    for (const cookie of [cluster, manager, staff]) {
      expect((await get('/settings/logs', cookie)).body.data.items).toEqual([]);
    }
  });

  it('two saves at once leave one of them whole', async () => {
    await Promise.all([save('staff', ['calendar', 'sales', 'sales:payments']), save('staff', ['history', 'contests'])]);
    const result = (await get('/permissions', admin)).body.data.staff;
    expect([['sales', 'calendar', 'sales:payments'], ['contests', 'history']]).toContainEqual(result);
  });

  it('add no statement to a request', async () => {
    ctx.queries.reset();
    await get('/auth/me', manager).expect(200);
    expect(ctx.queries.count).toBeLessThanOrEqual(2);
  });
});
