import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

/** leave-module.md phase 0: the HR role exists, signs in, and is refused by every other module (L17, L18). */
let ctx: TestContext;
let admin: string;
let hr: string;
let cluster: string;

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx, 'admin');
  hr = await login(ctx, 'leela');
  cluster = await login(ctx, 'rahul');
});
afterAll(async () => {
  await ctx?.close();
});

const get = (path: string, cookie: string) => ctx.http().get(API + path).set('Cookie', cookie);
const send = (method: 'post' | 'patch' | 'put', path: string, body: object, cookie: string) =>
  ctx.http()[method](API + path).set('Origin', ORIGIN).set('Cookie', cookie).send(body);

describe('L1 the HR role', () => {
  it('signs in with Leaves only and every live salon in scope', async () => {
    const me = (await get('/auth/me', hr).expect(200)).body.data;
    expect(me).toMatchObject({ id: 'h1', role: 'hr', menus: ['leaves'] });
    const boot = (await get('/bootstrap', hr).expect(200)).body.data;
    const adminBoot = (await get('/bootstrap', admin).expect(200)).body.data;
    expect(boot.salons.map((s: { id: string }) => s.id)).toEqual(adminBoot.salons.map((s: { id: string }) => s.id));
    expect(boot.settings).toEqual({});
    expect(boot.checklists).toEqual({ day: [], closing: null, deepclean: null });
  });

  it('can change their own password like everyone else', async () => {
    await send('post', '/auth/password', { currentPassword: 'wrong-Password1', newPassword: 'Leela@12345' }, hr).expect(400);
  });
});

describe('L18 HR is refused by every other module', () => {
  it.each([
    '/users',
    '/permissions',
    '/settings/logs',
    '/records',
    '/checklists',
    '/checklists/config',
    '/reports',
    '/reports/settings',
    '/reports/people',
    '/calendar?from=2026-12-01&to=2026-12-31',
    '/calendar/people',
    '/clients',
    '/client-imports',
    '/sales/settings',
    '/sales/targets?month=2026-12',
    '/sales/payments?month=2026-12',
  ])('GET %s is 403', async (path) => {
    expect((await get(path, hr).expect(403)).body.error.code).toBe('FORBIDDEN');
  });

  it.each([
    ['post', '/users', { name: 'X', role: 'staff', username: 'hrmade', password: 'Staff@1234' }],
    ['patch', '/salons/s1', { name: 'X' }],
    ['post', '/reports', { date: '2026-12-10', reports: ['x'] }],
    ['post', '/clients', { name: 'X', phone: '9000000000' }],
    ['post', '/sales/payments', { salonId: 's1' }],
    ['put', '/permissions/hr', { menus: ['leaves'] }],
  ] as const)('%s %s is 403', async (method, path, body) => {
    expect((await send(method, path, body, hr).expect(403)).body.error.code).toBe('FORBIDDEN');
  });
});

describe('L2 HR accounts', () => {
  it('admin creates one; a cluster manager cannot', async () => {
    const made = await send('post', '/users', { name: 'Second HR', role: 'hr', username: 'hr2', password: 'Second@1234' }, admin).expect(201);
    expect(made.body.data).toMatchObject({ role: 'hr', salons: [] });
    await send('post', '/users', { name: 'X', role: 'hr', username: 'hr3', password: 'Second@1234' }, cluster).expect(403);
    const list = (await get('/users', admin).expect(200)).body.data as Array<{ role: string }>;
    expect(list.map((u) => u.role).slice(0, 3)).toEqual(['admin', 'hr', 'hr']);
  });

  it('an HR account never holds a salon', async () => {
    await send('post', '/users', { name: 'X', role: 'hr', username: 'hr4', password: 'Second@1234', salonId: 's1' }, admin).expect(400);
  });
});

describe('L17 HR menus', () => {
  it('admin sees them, and HR can have Leaves only', async () => {
    expect((await get('/permissions', admin).expect(200)).body.data.hr).toEqual(['leaves']);
    for (const menus of [['leaves', 'calendar'], ['clients'], ['leaves', 'sales', 'sales:payments']]) {
      const res = await send('put', '/permissions/hr', { menus }, admin).expect(400);
      expect(res.body.error.message).toBe('HR can only have Leaves.');
    }
    await send('put', '/permissions/hr', { menus: ['leaves'] }, admin).expect(200);
  });
});
