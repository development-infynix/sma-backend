import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, todayInKolkata } from '../src/common/dates.js';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

let ctx: TestContext;
let admin: string;
let cluster: string;
let manager: string;
let staff: string;

const today = todayInKolkata();

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx, 'admin');
  cluster = await login(ctx, 'rahul');
  manager = await login(ctx, 'anjali');
  staff = await login(ctx, 'nisha');
  await ctx.db.query(
    `insert into clients (id, name, phone, source) values
       ('cl1', 'Client One', '9000000001', 'manual'),
       ('cl2', 'Client Two', '9000000002', 'manual')`,
  );
});
afterAll(async () => {
  await ctx?.close();
});

const record = (body: Record<string, unknown>, cookie = admin) =>
  ctx.http().post(`${API}/sales/payments`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
const list = (cookie: string, query = '') =>
  ctx.http().get(`${API}/sales/payments${query ? `?${query}` : ''}`).set('Cookie', cookie);
const one = (id: string, cookie: string) =>
  ctx.http().get(`${API}/sales/payments/${id}`).set('Cookie', cookie);
const history = (id: string, cookie: string) =>
  ctx.http().get(`${API}/sales/payments/${id}/history`).set('Cookie', cookie);
const edit = (id: string, body: object, cookie: string) =>
  ctx.http().patch(`${API}/sales/payments/${id}`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
const cancel = (id: string, cookie: string, reason?: string) =>
  ctx.http().post(`${API}/sales/payments/${id}/cancel`).set('Origin', ORIGIN).set('Cookie', cookie).send({ reason });

const payment = (over: Record<string, unknown> = {}) => ({
  clientId: 'cl1',
  salonId: 's1',
  paidOn: today,
  service: 1000,
  product: 0,
  method: 'cash',
  ...over,
});

describe('Sales payments', () => {
  it('each role records in a salon of its scope only', async () => {
    const mine = await record(payment(), staff).expect(201);
    expect(mine.body.data).toMatchObject({
      salon: { id: 's1', name: 'Edappally' },
      client: { id: 'cl1', name: 'Client One' },
      status: 'paid',
      total: 1000,
    });
    await record(payment({ salonId: 's1' }), manager).expect(201);
    await record(payment({ salonId: 's2' }), cluster).expect(201);
    await record(payment({ salonId: 's4' }), admin).expect(201);

    const refused = await record(payment({ salonId: 's2' }), staff).expect(403);
    expect(refused.body.error.code).toBe('OUT_OF_SCOPE');
    await record(payment({ salonId: 's4' }), manager).expect(403);
  });

  it('validates amounts, method, date window and client', async () => {
    await record(payment({ service: 0, product: 0 })).expect(400);
    await record(payment({ service: 0, product: 500 })).expect(201);
    await record(payment({ method: 'cheque' })).expect(400);
    await record(payment({ paidOn: addDays(today, 1) })).expect(400);
    await record(payment({ paidOn: addDays(today, -8) }), manager).expect(400);
    await record(payment({ paidOn: addDays(today, -8) })).expect(201);
    await record(payment({ note: 'x'.repeat(501) })).expect(400);
    await record(payment({ clientId: undefined })).expect(400);
    await record(payment({ newClient: { name: 'Both', phone: '9000000009' } })).expect(400);
    await record(payment({ clientId: 'nope' })).expect(400);
  });

  it('creates a new client with the payment, and names a duplicate instead', async () => {
    const before = (await list(admin, 'status=all')).body.data.total;
    const created = await record(payment({ clientId: undefined, newClient: { name: 'Fresh Person', phone: '9000000009' } })).expect(201);
    expect(created.body.data.client.name).toBe('Fresh Person');
    const picker = await ctx.http().get(`${API}/sales/payments/clients?q=Fresh`).set('Cookie', staff).expect(200);
    expect(picker.body.data).toEqual([{ id: created.body.data.client.id, name: 'Fresh Person', phone: '9000000009' }]);

    const duplicate = await record(payment({ clientId: undefined, newClient: { name: 'Again', phone: '9000000001' } })).expect(409);
    expect(duplicate.body.error.details).toMatchObject({ field: 'phone', clientId: 'cl1', clientName: 'Client One' });
    expect((await list(admin, 'status=all')).body.data.total).toBe(before + 1);
  });

  it('narrows reads by salon and answers 403 outside the scope', async () => {
    const managerView = (await list(manager)).body.data;
    expect(managerView.items.every((item: { salon: { id: string } }) => item.salon.id === 's1')).toBe(true);

    const clusterView = (await list(cluster)).body.data;
    const salons = new Set(clusterView.items.map((item: { salon: { id: string } }) => item.salon.id));
    expect([...salons].every((id) => ['s1', 's2', 's3'].includes(id as string))).toBe(true);

    const adminOnly = (await list(admin, 'salonId=s4')).body.data;
    const id = adminOnly.items[0].id as string;
    await one(id, manager).expect(403);
    await one(id, admin).expect(200);
    await one('00000000-0000-0000-0000-000000000000', admin).expect(404);
  });

  it('filters by month, method, status and client search', async () => {
    await record(payment({ method: 'upi', product: 200 }), staff).expect(201);
    const upi = (await list(admin, 'method=upi')).body.data;
    expect(upi.items.every((item: { method: string }) => item.method === 'upi')).toBe(true);
    const search = (await list(admin, 'q=Client Two')).body.data;
    expect(search.items.every((item: { client: { name: string } }) => item.client.name === 'Client Two')).toBe(true);
    const old = (await list(admin, `month=2020-01`)).body.data;
    expect(old.items).toEqual([]);
  });

  it('the recorder edits and cancels on the day; others cannot', async () => {
    const made = (await record(payment(), staff).expect(201)).body.data;
    await edit(made.id, { service: 1500 }, manager).expect(403);
    const edited = (await edit(made.id, { service: 1500, product: 100 }, staff).expect(200)).body.data;
    expect(edited).toMatchObject({ service: 1500, product: 100, total: 1600 });
    await cancel(made.id, staff, 'Wrong amount').expect(200);
    await edit(made.id, { service: 1 }, staff).expect(409);
    await cancel(made.id, staff).expect(409);
    const later = (await one(made.id, admin)).body.data;
    expect(later).toMatchObject({ status: 'cancelled', cancelReason: 'Wrong amount' });
  });

  it('after the day only admin may change it', async () => {
    const made = (await record(payment(), staff).expect(201)).body.data;
    await ctx.db.query(`update payments set created_at = now() - interval '2 days' where id = $1`, [made.id]);
    const refused = await edit(made.id, { service: 2000 }, staff).expect(403);
    expect(refused.body.error.message).toContain('Only admin');
    await edit(made.id, { service: 2000 }, admin).expect(200);
  });

  it('keeps a history of created, edited and cancelled', async () => {
    const made = (await record(payment(), staff).expect(201)).body.data;
    await edit(made.id, { method: 'card' }, staff).expect(200);
    await cancel(made.id, staff).expect(200);
    const log = (await history(made.id, staff).expect(200)).body.data;
    expect(log.items.map((item: { action: string }) => item.action)).toEqual(['cancelled', 'updated', 'created']);
    expect(log.items[1].meta.changes).toEqual([{ field: 'method', from: 'cash', to: 'card' }]);
    await history('00000000-0000-0000-0000-000000000000', admin).expect(404);
  });

  it('totals leave cancelled payments out, whatever the filter', async () => {
    const month = today.slice(0, 7);
    const before = (await list(admin, `month=${month}`)).body.data.totals;
    const made = (await record(payment({ service: 777, product: 0 }), staff).expect(201)).body.data;
    const paid = (await list(admin, `month=${month}`)).body.data.totals;
    expect(paid.total).toBe(before.total + 777);
    await cancel(made.id, staff).expect(200);
    const after = (await list(admin, `month=${month}`)).body.data.totals;
    expect(after).toEqual(before);
    const all = (await list(admin, `month=${month}&status=all`)).body.data;
    expect(all.totals).toEqual(before);
    expect(all.items.some((item: { id: string }) => item.id === made.id)).toBe(true);
  });

  it('a tab switched off refuses the API', async () => {
    const current = (await ctx.http().get(`${API}/permissions`).set('Cookie', admin).expect(200)).body.data.manager as string[];
    await ctx.http().put(`${API}/permissions/manager`).set('Origin', ORIGIN).set('Cookie', admin)
      .send({ menus: current.filter((key) => key !== 'sales:payments') }).expect(200);
    await list(manager).expect(403);
    await record(payment(), manager).expect(403);
    await ctx.http().put(`${API}/permissions/manager`).set('Origin', ORIGIN).set('Cookie', admin)
      .send({ menus: current }).expect(200);
    await list(manager).expect(200);
  });

  it('stays inside the statement budget', async () => {
    ctx.queries.reset();
    await list(admin).expect(200);
    expect(ctx.queries.count).toBeLessThanOrEqual(3);
    ctx.queries.reset();
    const made = (await record(payment(), staff).expect(201)).body.data;
    expect(ctx.queries.count).toBeLessThanOrEqual(3);
    ctx.queries.reset();
    await edit(made.id, { service: 1111 }, staff).expect(200);
    expect(ctx.queries.count).toBeLessThanOrEqual(6);
  });
});
