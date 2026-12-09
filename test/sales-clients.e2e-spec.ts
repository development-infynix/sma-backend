import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayInKolkata } from '../src/common/dates.js';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

let ctx: TestContext;
let admin: string;

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx, 'admin');
});
afterAll(async () => {
  await ctx?.close();
});

const createClient = (body: object) =>
  ctx.http().post(`${API}/clients`).set('Origin', ORIGIN).set('Cookie', admin).send(body);

describe('Clients and payments (S15)', () => {
  it('counts a client’s payments and deletes them with the client', async () => {
    const client = (await createClient({ name: 'Paying Person', phone: '9222222222' }).expect(201)).body.data;
    await ctx.http().post(`${API}/sales/payments`).set('Origin', ORIGIN).set('Cookie', admin).send({
      clientId: client.id,
      salonId: 's1',
      paidOn: todayInKolkata(),
      service: 500,
      product: 0,
      method: 'cash',
    }).expect(201);

    expect((await ctx.http().get(`${API}/clients/${client.id}`).set('Cookie', admin).expect(200)).body.data.paymentCount).toBe(1);
    const counted = await ctx.http().post(`${API}/clients/payment-count`).set('Origin', ORIGIN).set('Cookie', admin)
      .send({ ids: [client.id] }).expect(200);
    expect(counted.body.data).toEqual({ count: 1 });

    await ctx.http().delete(`${API}/clients/${client.id}`).set('Origin', ORIGIN).set('Cookie', admin).expect(200);
    const left = await ctx.db.query<{ n: number }>('select count(*)::int as n from payments where client_id = $1', [client.id]);
    expect(left.rows[0]!.n).toBe(0);
  });

  it('reports an import’s payments', async () => {
    await ctx.db.query(`insert into client_imports (id, name, file_name, row_count) values ('imp1', 'Import One', 'one.xlsx', 1)`);
    await ctx.db.query(`insert into clients (id, name, phone, source, import_id) values ('ci1', 'Imported Person', '9111111111', 'imported', 'imp1')`);
    await ctx.db.query(`insert into payments (id, salon_id, client_id, paid_on, method, service) values ('pay1', 's1', 'ci1', current_date, 'cash', 10)`);

    const imports = (await ctx.http().get(`${API}/client-imports`).set('Cookie', admin).expect(200)).body.data;
    expect(imports.find((item: { id: string }) => item.id === 'imp1')).toMatchObject({ clientCount: 1, paymentCount: 1 });
  });

  it('refuses another role the payment count', async () => {
    const manager = await login(ctx, 'anjali');
    await ctx.http().post(`${API}/clients/payment-count`).set('Origin', ORIGIN).set('Cookie', manager)
      .send({ ids: ['ci1'] }).expect(403);
  });
});
