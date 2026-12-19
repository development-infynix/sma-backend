import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

const DEFAULTS = {
  cluster: ['sales', 'clients', 'calendar', 'notices', 'deepclean', 'contests', 'checklists', 'sales:targets', 'sales:payments'],
  manager: ['sales', 'clients', 'calendar', 'notices', 'deepclean', 'contests', 'checklists', 'sales:targets', 'sales:payments'],
  staff: ['calendar', 'notices'],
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
/** A save from a screen that lists Notices (the artifact UI). */
const saveAll = (role: string, menus: unknown) =>
  ctx.http().put(`${API}/permissions/${role}`).set('Origin', ORIGIN).set('Cookie', admin).send({ menus, withNotices: true });

describe('BR-42 menu permissions', () => {
  it('start as the menus each role had, in the migration', async () => {
    const rows = await ctx.db.query<{ role: string; n: number }>('select role, count(*)::int as n from role_menus group by role order by role');
    expect(rows.rows).toEqual([{ role: 'cluster', n: 11 }, { role: 'hr', n: 1 }, { role: 'manager', n: 9 }, { role: 'staff', n: 2 }]);
    expect((await get('/permissions', admin).expect(200)).body.data).toEqual(DEFAULTS);
  });

  it('only admin reads or changes them', async () => {
    for (const cookie of [cluster, manager, staff]) {
      expect((await get('/permissions', cookie).expect(403)).body.error.code).toBe('FORBIDDEN');
      await save('staff', ['calendar'], cookie).expect(403);
    }
    expect((await get('/permissions', admin)).body.data).toEqual(DEFAULTS);
  });

  it.each([
    ['admin', ['calendar']],
    ['nobody', ['calendar']],
    ['manager', []],
    ['manager', ['settings']],
    ['manager', ['approvals']], // removed menus
    ['cluster', ['dashboard']], // a fixed screen, not a permission
    ['manager', ['staff']],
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
    const saved = await saveAll('manager', ['reports', 'sales', 'sales:payments']).expect(200);
    expect(saved.body.data).toEqual(['sales', 'reports', 'sales:payments']);
    expect((await get('/auth/me', manager)).body.data.menus).toEqual(['sales', 'reports', 'sales:payments']);
    expect((await get('/bootstrap', manager)).body.data.user.menus).toEqual(['sales', 'reports', 'sales:payments']);
    const signedIn = await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN).send({ username: 'anjali', password: 'Anjali@1234' }).expect(200);
    expect(signedIn.body.data.user.menus).toEqual(['sales', 'reports', 'sales:payments']);
    expect((await get('/auth/me', cluster)).body.data.menus).toEqual(DEFAULTS.cluster);
  });

  it('Notices: a screen without it leaves it as it was; one with it turns it on and off', async () => {
    await saveAll('manager', DEFAULTS.manager).expect(200);
    // main's Permissions screen does not list Notices: its saves keep the setting.
    await save('manager', ['sales', 'sales:payments']).expect(200);
    expect((await get('/permissions', admin)).body.data.manager).toEqual(['sales', 'notices', 'sales:payments']);
    await saveAll('manager', ['sales', 'sales:payments']).expect(200);
    expect((await get('/permissions', admin)).body.data.manager).toEqual(['sales', 'sales:payments']);
    await save('manager', ['sales', 'notices', 'sales:payments']).expect(200);
    expect((await get('/permissions', admin)).body.data.manager).toEqual(['sales', 'sales:payments']);
    await saveAll('manager', ['notices']).expect(200);
    expect((await get('/permissions', admin)).body.data.manager).toEqual(['notices']);
    await ctx.http().put(`${API}/permissions/manager`).set('Origin', ORIGIN).set('Cookie', admin).send({ menus: ['sales'], withNotices: 'yes' }).expect(400);
    await saveAll('hr', ['leaves', 'notices']).expect(400);
  });

  it('Settings is no menu permission: managers keep their accounts and log, within their scope', async () => {
    const before = (await get('/users', manager).expect(200)).body.data;
    await save('manager', ['sales', 'sales:payments']).expect(200);
    await save('cluster', ['calendar']).expect(200);
    for (const cookie of [manager, cluster, admin]) {
      await get('/users', cookie).expect(200);
      await get('/settings/logs', cookie).expect(200);
    }
    expect((await get('/users', manager)).body.data).toEqual(before);
    await ctx.http().patch(`${API}/users/st2`).set('Origin', ORIGIN).set('Cookie', manager).send({ name: 'X' }).expect(403);
    await ctx.http().patch(`${API}/salons/s1`).set('Origin', ORIGIN).set('Cookie', manager).send({ name: 'X' }).expect(403);
  });

  it('every menu on gives staff no account access', async () => {
    await save('staff', ['sales', 'sales:payments', 'contests']).expect(200);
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
    await Promise.all([save('staff', ['calendar', 'sales', 'sales:payments']), save('staff', ['deepclean', 'contests'])]);
    const result = (await get('/permissions', admin)).body.data.staff;
    expect([['sales', 'calendar', 'notices', 'sales:payments'], ['notices', 'deepclean', 'contests']]).toContainEqual(result);
  });

  it('add no statement to a request', async () => {
    ctx.queries.reset();
    await get('/auth/me', manager).expect(200);
    expect(ctx.queries.count).toBeLessThanOrEqual(2);
  });
});
