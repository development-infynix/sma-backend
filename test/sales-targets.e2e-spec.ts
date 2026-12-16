import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayInKolkata } from '../src/common/dates.js';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

let ctx: TestContext;
let admin: string;
let cluster: string;
let manager: string;
let staff: string;

const thisMonth = () => todayInKolkata().slice(0, 7);

function shiftMonth(base: string, months: number): string {
  const [year, month] = base.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, month - 1 + months, 1)).toISOString().slice(0, 7);
}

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

type Amounts = { service: number; product: number };
type Roles = { manager: Amounts; staff: Amounts };

const getTargets = (cookie: string, month?: string) =>
  ctx.http().get(`${API}/sales/targets${month ? `?month=${month}` : ''}`).set('Cookie', cookie);
const getRoles = (salonId: string, month: string, cookie = admin) =>
  ctx.http().get(`${API}/sales/targets/${salonId}/${month}/roles`).set('Cookie', cookie);
const zero = { service: 0, product: 0 };
const save = (salonId: string, month: string, roles: Partial<Roles> | object, cookie = admin) =>
  ctx
    .http()
    .put(`${API}/sales/targets/${salonId}/${month}`)
    .set('Origin', ORIGIN)
    .set('Cookie', cookie)
    .send(roles);
const saveRoles = (salonId: string, month: string, roles: Partial<Roles>, cookie = admin) =>
  save(salonId, month, { manager: zero, staff: zero, ...roles }, cookie);
const saveSettings = (targetCloseDay: unknown, cookie = admin) =>
  ctx.http().patch(`${API}/sales/settings`).set('Origin', ORIGIN).set('Cookie', cookie).send({ targetCloseDay });
const salonOf = async (salonId: string, month: string) =>
  ((await getTargets(admin, month).expect(200)).body.data.salons as Array<{ id: string; service: number; product: number }>).find(
    (salon) => salon.id === salonId,
  );

// Fixture: s1 Edappally is managed by m1 (anjali) with one staff, st1 (nisha); s2 by m2 with st2.

describe('Sales targets', () => {
  it('sets the salon target from its role targets, and each role sees its own salons', async () => {
    const month = shiftMonth(thisMonth(), 1);
    await saveRoles('s1', month, { manager: { service: 400000, product: 60000 }, staff: { service: 200000, product: 40000 } }).expect(200);

    const adminView = (await getTargets(admin, month).expect(200)).body.data;
    expect(adminView.salons).toHaveLength(5);
    expect(adminView.salons.find((salon: { id: string }) => salon.id === 's1')).toMatchObject({
      name: 'Edappally',
      managerName: 'Anjali Krishnan',
      clusterName: 'Rahul Menon',
      service: 600000,
      product: 100000,
    });
    expect(adminView.hasAny).toBe(true);
    expect(adminView.open).toBe(true);

    const clusterView = (await getTargets(cluster, month).expect(200)).body.data;
    expect(clusterView.salons.map((salon: { id: string }) => salon.id)).toEqual(['s1', 's2', 's3']);

    const managerView = (await getTargets(manager, month).expect(200)).body.data;
    expect(managerView.salons.map((salon: { id: string }) => salon.id)).toEqual(['s1']);
  });

  it('counts the staff target once for each active staff member', async () => {
    const month = shiftMonth(thisMonth(), 7);
    await ctx.db.query(`insert into users (id, name, username, role, salon_id, active, password_hash)
      select 'st1b', 'Second Staff', 'secondstaff', 'staff', 's1', true, password_hash from users where id = 'st1'`);
    try {
      await saveRoles('s1', month, { manager: { service: 100, product: 10 }, staff: { service: 50, product: 5 } }).expect(200);
      expect(await salonOf('s1', month)).toMatchObject({ service: 200, product: 20 });
      const roles = (await getRoles('s1', month).expect(200)).body.data;
      expect(roles).toMatchObject({ managerName: 'Anjali Krishnan', staffCount: 2, manager: { service: 100, product: 10 }, staff: { service: 50, product: 5 } });
    } finally {
      await ctx.db.query(`delete from users where id = 'st1b'`);
    }
  });

  it('never lets staff read or write targets', async () => {
    await getTargets(staff).expect(403);
    await saveRoles('s1', thisMonth(), { staff: { service: 1, product: 1 } }, staff).expect(403);
    await getRoles('s1', thisMonth(), staff).expect(403);
  });

  it('only admin writes: cluster and manager are refused', async () => {
    const month = shiftMonth(thisMonth(), 1);
    await saveRoles('s1', month, { staff: { service: 1, product: 1 } }, cluster).expect(403);
    await saveRoles('s1', month, { staff: { service: 1, product: 1 } }, manager).expect(403);
  });

  it('validates the roles, the amounts and the month', async () => {
    await saveRoles('s1', thisMonth(), { staff: { service: -1, product: 1 } }).expect(400);
    await saveRoles('s1', thisMonth(), { staff: { service: 1_000_000_000, product: 1 } }).expect(400);
    await save('s1', thisMonth(), { manager: zero }).expect(400);
    await save('s1', thisMonth(), { manager: zero, staff: { service: 1 } }).expect(400);
    await save('s1', thisMonth(), { service: 1, product: 1 }).expect(400);
    await getTargets(admin, '2026-13').expect(400);
    await saveRoles('s1', 'not-a-month', { staff: { service: 1, product: 1 } }).expect(400);
  });

  it('clears a role with 0/0, and the salon with both', async () => {
    const month = shiftMonth(thisMonth(), 2);
    await saveRoles('s2', month, { manager: { service: 50, product: 0 }, staff: { service: 30, product: 5 } }).expect(200);
    await saveRoles('s2', month, { manager: { service: 50, product: 0 } }).expect(200);
    expect(await salonOf('s2', month)).toMatchObject({ service: 50, product: 0 });
    expect((await getRoles('s2', month)).body.data.staff).toMatchObject({ service: 0, product: 0 });
    expect((await getTargets(admin, month)).body.data.hasAny).toBe(true);

    await saveRoles('s2', month, {}).expect(200);
    expect(await salonOf('s2', month)).toMatchObject({ service: 0, product: 0 });
    expect((await getTargets(admin, month)).body.data.hasAny).toBe(false);
  });

  it('refuses a past month and allows a future one', async () => {
    const past = shiftMonth(thisMonth(), -2);
    const future = shiftMonth(thisMonth(), 2);
    const refused = await saveRoles('s1', past, { staff: { service: 10, product: 10 } }).expect(409);
    expect(refused.body.error.code).toBe('CONFLICT');
    await saveRoles('s1', future, { staff: { service: 10, product: 10 } }).expect(200);
    expect((await getTargets(admin, past)).body.data.open).toBe(false);
    expect((await getTargets(admin, future)).body.data.open).toBe(true);
  });

  it('saves the closing day and shows it on the targets view', async () => {
    await saveSettings(10).expect(200);
    const view = (await getTargets(admin)).body.data;
    expect(view.targetCloseDay).toBe(10);
    expect(view.closesOn).toBe(`${thisMonth()}-10`);
    await saveSettings(5).expect(200);
  });

  it('keeps the Target settings for admin only', async () => {
    expect((await ctx.http().get(`${API}/sales/settings`).set('Cookie', admin).expect(200)).body.data).toEqual({ targetCloseDay: 5 });
    await saveSettings(0).expect(400);
    await saveSettings(29).expect(400);
    await saveSettings(10, cluster).expect(403);
    expect((await ctx.http().get(`${API}/sales/settings`).set('Cookie', manager).expect(200)).body.data).toEqual({ targetCloseDay: 5 });
  });

  it('shows each salon’s paid sales this month, never cancelled ones', async () => {
    const client = (await ctx.http().post(`${API}/clients`).set('Origin', ORIGIN).set('Cookie', admin)
      .send({ name: 'Progress Client', phone: '9333333333' }).expect(201)).body.data;
    const pay = (service: number, product: number) =>
      ctx.http().post(`${API}/sales/payments`).set('Origin', ORIGIN).set('Cookie', admin)
        .send({ clientId: client.id, salonId: 's3', paidOn: todayInKolkata(), service, product, method: 'cash' }).expect(201);
    await pay(1000, 200);
    const cancelled = (await pay(5000, 0)).body.data;
    await ctx.http().post(`${API}/sales/payments/${cancelled.id}/cancel`).set('Origin', ORIGIN).set('Cookie', admin)
      .send({ reason: 'test' }).expect(200);
    const salon = (await getTargets(admin).expect(200)).body.data.salons.find((item: { id: string }) => item.id === 's3');
    expect(salon.achieved).toBe(1200);
    expect(salon).toMatchObject({ achievedService: 1000, achievedProduct: 200, payments: 1 });
    const next = (await getTargets(admin, shiftMonth(thisMonth(), 1)).expect(200)).body.data.salons.find((item: { id: string }) => item.id === 's3');
    expect(next).toMatchObject({ achieved: 0, achievedService: 0, achievedProduct: 0, payments: 0 });
  });

  it('reads targets in one handler statement', async () => {
    ctx.queries.reset();
    await getTargets(admin).expect(200);
    expect(ctx.queries.count).toBeLessThanOrEqual(3);
  });
});

describe('Role targets (S19)', () => {
  it('reads the salon’s manager, staff count and role targets, with last month', async () => {
    const before = shiftMonth(thisMonth(), 4);
    const after = shiftMonth(thisMonth(), 5);
    await saveRoles('s1', before, { manager: { service: 90000, product: 5000 }, staff: { service: 40000, product: 2000 } }).expect(200);
    const roles = (await getRoles('s1', after).expect(200)).body.data;
    expect(roles).toMatchObject({
      managerName: 'Anjali Krishnan',
      staffCount: 1,
      manager: { service: 0, product: 0, lastService: 90000, lastProduct: 5000 },
      staff: { service: 0, product: 0, lastService: 40000, lastProduct: 2000 },
    });
  });

  it('credits each person with the paid sales they recorded at the salon this month', async () => {
    const client = (await ctx.http().post(`${API}/clients`).set('Origin', ORIGIN).set('Cookie', admin)
      .send({ name: 'People Client', phone: '9444444444' }).expect(201)).body.data;
    const pay = (cookie: string, service: number) =>
      ctx.http().post(`${API}/sales/payments`).set('Origin', ORIGIN).set('Cookie', cookie)
        .send({ clientId: client.id, salonId: 's1', paidOn: todayInKolkata(), service, product: 0, method: 'cash' }).expect(201);
    await pay(manager, 700);
    await pay(staff, 300);
    await pay(staff, 200);
    const people = (await getRoles('s1', thisMonth()).expect(200)).body.data.people;
    expect(people).toEqual([
      { userId: 'm1', name: 'Anjali Krishnan', role: 'manager', achieved: 700 },
      expect.objectContaining({ userId: 'st1', role: 'staff', achieved: 500 }),
    ]);
  });

  it('lets cluster and manager read their salons’ roles, never others', async () => {
    const month = thisMonth();
    await getRoles('s1', month, cluster).expect(200);
    await getRoles('s1', month, manager).expect(200);
    await getRoles('s4', month, cluster).expect(403);
    await getRoles('s2', month, manager).expect(403);
    await getRoles('nope', month).expect(403);
  });

  it('reads and saves in one handler statement each', async () => {
    const month = shiftMonth(thisMonth(), 1);
    ctx.queries.reset();
    await getRoles('s1', month).expect(200);
    expect(ctx.queries.count).toBeLessThanOrEqual(3);
    ctx.queries.reset();
    await saveRoles('s1', month, { staff: { service: 3, product: 0 } }).expect(200);
    expect(ctx.queries.count).toBeLessThanOrEqual(3);
  });
});
