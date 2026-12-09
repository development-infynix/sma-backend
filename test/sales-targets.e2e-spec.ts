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

const getTargets = (cookie: string, month?: string) =>
  ctx.http().get(`${API}/sales/targets${month ? `?month=${month}` : ''}`).set('Cookie', cookie);
const setTarget = (salonId: string, month: string, body: object, cookie = admin) =>
  ctx.http().put(`${API}/sales/targets/${salonId}/${month}`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
const copy = (month: string, cookie = admin) =>
  ctx.http().post(`${API}/sales/targets/copy`).set('Origin', ORIGIN).set('Cookie', cookie).send({ month });
const saveSettings = (targetCloseDay: unknown, cookie = admin) =>
  ctx.http().patch(`${API}/sales/settings`).set('Origin', ORIGIN).set('Cookie', cookie).send({ targetCloseDay });

describe('Sales targets', () => {
  it('admin sets a target, and each role sees its own salons', async () => {
    const month = shiftMonth(thisMonth(), 1);
    await setTarget('s1', month, { service: 600000, product: 100000 }).expect(200);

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

  it('never lets staff read or write targets', async () => {
    await getTargets(staff).expect(403);
    await setTarget('s1', thisMonth(), { service: 1, product: 1 }, staff).expect(403);
  });

  it('only admin writes: cluster and manager are refused', async () => {
    const month = shiftMonth(thisMonth(), 1);
    await setTarget('s1', month, { service: 1, product: 1 }, cluster).expect(403);
    await setTarget('s1', month, { service: 1, product: 1 }, manager).expect(403);
    await copy(month, manager).expect(403);
  });

  it('validates the amounts and the month', async () => {
    await setTarget('s1', thisMonth(), { service: -1, product: 1 }).expect(400);
    await setTarget('s1', thisMonth(), { service: 1_000_000_000, product: 1 }).expect(400);
    await setTarget('s1', thisMonth(), { service: 1 }).expect(400);
    await getTargets(admin, '2026-13').expect(400);
    await setTarget('s1', 'not-a-month', { service: 1, product: 1 }).expect(400);
  });

  it('clears a target with 0/0', async () => {
    const month = shiftMonth(thisMonth(), 2);
    await setTarget('s2', month, { service: 50, product: 0 }).expect(200);
    expect((await getTargets(admin, month)).body.data.hasAny).toBe(true);
    await setTarget('s2', month, { service: 0, product: 0 }).expect(200);
    const view = (await getTargets(admin, month)).body.data;
    expect(view.salons.find((salon: { id: string }) => salon.id === 's2')).toMatchObject({ service: 0, product: 0 });
    expect(view.hasAny).toBe(false);
  });

  it('refuses a past month and allows a future one', async () => {
    const past = shiftMonth(thisMonth(), -2);
    const future = shiftMonth(thisMonth(), 2);
    const refused = await setTarget('s1', past, { service: 10, product: 10 }).expect(409);
    expect(refused.body.error.code).toBe('CONFLICT');
    await setTarget('s1', future, { service: 10, product: 10 }).expect(200);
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

  it('copies last month only into an open, empty month', async () => {
    const target = shiftMonth(thisMonth(), 3);
    const source = shiftMonth(thisMonth(), 2);
    await setTarget('s1', source, { service: 111, product: 22 }).expect(200);
    await setTarget('s2', source, { service: 33, product: 44 }).expect(200);

    const copied = await copy(target).expect(200);
    expect(copied.body.data.copied).toBe(2);
    const view = (await getTargets(admin, target)).body.data;
    expect(view.salons.find((salon: { id: string }) => salon.id === 's1')).toMatchObject({ service: 111, product: 22 });

    const again = await copy(target).expect(409);
    expect(again.body.error.message).toContain('already has targets');
  });

  it('keeps the Sales settings for admin only', async () => {
    expect((await ctx.http().get(`${API}/sales/settings`).set('Cookie', admin).expect(200)).body.data).toEqual({ targetCloseDay: 5 });
    await saveSettings(0).expect(400);
    await saveSettings(29).expect(400);
    await saveSettings(10, cluster).expect(403);
    expect((await ctx.http().get(`${API}/sales/settings`).set('Cookie', manager).expect(200)).body.data).toEqual({ targetCloseDay: 5 });
  });

  it('reads targets in one handler statement', async () => {
    ctx.queries.reset();
    await getTargets(admin).expect(200);
    expect(ctx.queries.count).toBeLessThanOrEqual(3);
  });
});
