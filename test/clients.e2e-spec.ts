import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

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
  await ctx.db.query('delete from clients');
  await ctx.db.query('delete from client_imports');
  // Staff start without the menu (D7); these tests give it to them.
  await ctx.db.query(`insert into role_menus (role, menu) values ('staff', 'clients') on conflict do nothing`);
});

const get = (path: string, cookie: string) => ctx.http().get(API + path).set('Cookie', cookie);
const send = (method: 'post' | 'patch' | 'delete', path: string, cookie: string, body?: object) => {
  const req = ctx.http()[method](API + path).set('Origin', ORIGIN).set('Cookie', cookie);
  return body ? req.send(body) : req;
};
const add = (body: object, cookie = admin) => send('post', '/clients', cookie, body);

describe('clients: access (§2.1)', () => {
  it('lets every role with the menu see and add, managers edit, admin delete', async () => {
    const made = (await add({ name: 'Anu', phone: '9876543210' }, staff).expect(201)).body.data;
    await get('/clients', staff).expect(200);
    await send('patch', `/clients/${made.id}`, staff, { name: 'X' }).expect(403);
    await send('patch', `/clients/${made.id}`, manager, { name: 'Anu M' }).expect(200);
    await send('patch', `/clients/${made.id}`, cluster, { name: 'Anu Mathew' }).expect(200);
    await send('delete', `/clients/${made.id}`, manager).expect(403);
    await send('post', '/clients/delete', cluster, { ids: [made.id] }).expect(403);
    await send('delete', `/clients/${made.id}`, admin).expect(200);
    await get(`/clients/${made.id}`, admin).expect(404);
  });

  it('closes every route without the menu', async () => {
    await ctx.db.query(`delete from role_menus where role = 'staff' and menu = 'clients'`);
    await get('/clients', staff).expect(403);
    await get('/client-imports', staff).expect(403);
    await add({ name: 'Anu', phone: '9876543210' }, staff).expect(403);
  });

  it('keeps imports to admin, but lists them for everyone with the menu', async () => {
    await get('/client-imports', staff).expect(200);
    await send('post', '/client-imports', manager, { name: 'Nov', fileName: 'a.csv', rowCount: 1 }).expect(403);
  });

  it('records the salon a staff member added from, and none for admin', async () => {
    const byStaff = (await add({ name: 'Anu', phone: '9876543210' }, staff).expect(201)).body.data;
    expect(byStaff.salon).not.toBeNull();
    expect(byStaff.createdBy.name).toBeTruthy();
    const byAdmin = (await add({ name: 'Bina', phone: '9876543211' }).expect(201)).body.data;
    expect(byAdmin.salon).toBeNull();
    expect(byAdmin.source).toBe('manual');
  });
});

describe('clients: validation (§2.2)', () => {
  it('needs a name and an email or phone, on create and on edit', async () => {
    expect((await add({ name: 'Anu' }).expect(400)).body.error.message).toBe('Add an email or a phone number.');
    await add({ phone: '9876543210' }).expect(400);
    await add({ name: 'Anu', email: 'not-an-email' }).expect(400);
    await add({ name: 'Anu', phone: '123' }).expect(400);
    await add({ name: 'Anu', phone: '9876543210', role: 'x' }).expect(400);
    const made = (await add({ name: 'Anu', phone: '9876543210' }).expect(201)).body.data;
    await send('patch', `/clients/${made.id}`, admin, { phone: '' }).expect(400);
    const edited = (await send('patch', `/clients/${made.id}`, admin, { phone: '', email: 'Anu@Mail.com' }).expect(200)).body.data;
    expect(edited).toMatchObject({ phone: null, email: 'anu@mail.com' });
  });

  it('stores phones as digits and checks custom fields', async () => {
    const made = (await add({ name: 'Anu', phone: '+91 98765-43210', customFields: { ' Birthday ': ' 12 Mar ', '': '' } }).expect(201)).body.data;
    expect(made).toMatchObject({ phone: '9876543210', customFields: { Birthday: '12 Mar' } });
    await add({ name: 'B', phone: '9876543299', customFields: { Hair: '' } }).expect(400);
    await add({ name: 'B', phone: '9876543299', customFields: { Hair: 'x', hair: 'y' } }).expect(400);
  });
});

describe('clients: duplicates (D2)', () => {
  it('refuses the same phone or email, however written, naming the client', async () => {
    const anu = (await add({ name: 'Anu', phone: '9876543210', email: 'anu@mail.com' }).expect(201)).body.data;
    const phone = await add({ name: 'Other', phone: '098765 43210' }).expect(409);
    expect(phone.body.error).toMatchObject({ code: 'CONFLICT', message: 'A client with this phone number already exists: Anu.' });
    expect(phone.body.error.details).toMatchObject({ field: 'phone', clientId: anu.id });
    const email = await add({ name: 'Other', email: ' ANU@mail.com' }).expect(409);
    expect(email.body.error.details.field).toBe('email');

    const bina = (await add({ name: 'Bina', phone: '9876543211' }).expect(201)).body.data;
    await send('patch', `/clients/${bina.id}`, admin, { phone: '+919876543210' }).expect(409);
    await send('patch', `/clients/${anu.id}`, admin, { phone: '9876543210', name: 'Anu M' }).expect(200);
  });

  it('lets only one of two racing creates in', async () => {
    const results = await Promise.all([add({ name: 'A', phone: '9000000001' }), add({ name: 'B', phone: '9000000001' })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe('clients: list (§2.6)', () => {
  it('pages 100 at a time, newest first, with the total', async () => {
    await ctx.db.query(
      `insert into clients (id, name, phone, source, created_at)
       select 'c' || n, 'Client ' || n, (9000000000 + n)::text, 'manual', now() - (n || ' minutes')::interval
       from generate_series(1, 150) n`,
    );
    const first = (await get('/clients', admin).expect(200)).body.data;
    expect(first).toMatchObject({ total: 150, page: 1, pageSize: 100, totalPages: 2 });
    expect(first.items).toHaveLength(100);
    expect(first.items[0].name).toBe('Client 1');
    ctx.queries.reset();
    const second = (await get('/clients?page=2', admin).expect(200)).body.data;
    expect(second.items).toHaveLength(50);
    expect(second.total).toBe(150);
    expect((await get('/clients?page=5', admin).expect(200)).body.data).toMatchObject({ total: 150, items: [] });
  });

  it('searches name, email and phone digits; % is literal', async () => {
    await add({ name: 'Anu Mathew', phone: '9876543210', email: 'anu@mail.com' });
    await add({ name: 'Bina 100%', phone: '9123456789' });
    const names = async (q: string) => (await get(`/clients?q=${encodeURIComponent(q)}`, admin)).body.data.items.map((c: { name: string }) => c.name);
    expect(await names('mathew')).toEqual(['Anu Mathew']);
    expect(await names('ANU@')).toEqual(['Anu Mathew']);
    expect(await names('98765 432')).toEqual(['Anu Mathew']);
    expect(await names('%')).toEqual(['Bina 100%']);
    expect(await names('nobody')).toEqual([]);
  });
});

describe('clients: history (§2.3)', () => {
  it('logs the create and each real edit, with the fields changed', async () => {
    const made = (await add({ name: 'Anu', phone: '9876543210' }, manager).expect(201)).body.data;
    await send('patch', `/clients/${made.id}`, admin, { name: 'Anu', phone: '9876543210' }).expect(200);
    await send('patch', `/clients/${made.id}`, admin, { email: 'anu@mail.com', customFields: { Hair: 'Curly' } }).expect(200);
    const history = (await get(`/clients/${made.id}/history`, staff).expect(200)).body.data;
    expect(history.hasMore).toBe(false);
    expect(history.items.map((i: { action: string }) => i.action)).toEqual(['updated', 'created']);
    expect(history.items[0].meta.changedFields).toEqual(['email', 'customFields']);
    expect(history.items[0].actor.id).toBe('u_admin');
    expect(history.items[1].meta).toMatchObject({ source: 'manual' });
    await get('/clients/nope/history', admin).expect(404);
  });
});

describe('clients: imports (§2.4)', () => {
  const start = async (rowCount: number) =>
    (await send('post', '/client-imports', admin, { name: 'November list', fileName: 'nov.xlsx', rowCount }).expect(201)).body.data;

  it('counts added, duplicate and skipped rows, then completes', async () => {
    await add({ name: 'Existing', phone: '9000000009' });
    const imp = await start(6);
    const batch = await send('post', `/client-imports/${imp.id}/batches`, admin, {
      rows: [
        { name: 'A', phone: '9000000001', customFields: { Hair: 'Curly' } },
        { name: 'B', email: 'b@mail.com' },
        { name: 'A again', phone: '+91 90000 00001' },
        { name: 'Existing again', phone: '9000000009' },
        { name: 'No contact' },
        { name: '', phone: '9000000002' },
      ],
    }).expect(200);
    expect(batch.body.data).toEqual({ added: 2, duplicates: 2, skipped: 2 });
    await send('post', `/client-imports/${imp.id}/complete`, admin).expect(200);
    await send('post', `/client-imports/${imp.id}/batches`, admin, { rows: [{ name: 'C', phone: '9000000003' }] }).expect(400);
    const [listed] = (await get('/client-imports', admin).expect(200)).body.data;
    expect(listed).toMatchObject({ status: 'completed', rowCount: 6, addedCount: 2, duplicateCount: 2, skippedCount: 2, clientCount: 2 });

    const filtered = (await get(`/clients?importId=${imp.id}`, admin)).body.data;
    expect(filtered.total).toBe(2);
    expect(filtered.items[0]).toMatchObject({ source: 'imported', import: { id: imp.id, name: 'November list' } });
    const history = (await get(`/clients/${filtered.items[0].id}/history`, admin)).body.data;
    expect(history.items[0].meta).toMatchObject({ source: 'imported', importName: 'November list' });
  });

  it('takes a full 500-row file in five batches', async () => {
    const imp = await start(500);
    for (let b = 0; b < 5; b++) {
      const rows = Array.from({ length: 100 }, (_, i) => ({ name: `Row ${b * 100 + i}`, phone: String(8000000000 + b * 100 + i) }));
      ctx.queries.reset();
      expect((await send('post', `/client-imports/${imp.id}/batches`, admin, { rows }).expect(200)).body.data.added).toBe(100);
    }
    expect((await get(`/clients?importId=${imp.id}`, admin)).body.data.total).toBe(500);
    await send('post', `/client-imports/${imp.id}/batches`, admin, { rows: Array.from({ length: 101 }, () => ({ name: 'x' })) }).expect(400);
  });

  it('deletes an import card: its clients 100 at a time, then the empty record', async () => {
    const imp = await start(150);
    for (const offset of [0, 100]) {
      const rows = Array.from({ length: offset ? 50 : 100 }, (_, i) => ({ name: `R${offset + i}`, phone: String(7000000000 + offset + i) }));
      await send('post', `/client-imports/${imp.id}/batches`, admin, { rows }).expect(200);
    }
    await send('delete', `/client-imports/${imp.id}`, admin).expect(400);
    expect((await send('delete', `/client-imports/${imp.id}/clients`, admin).expect(200)).body.data).toEqual({ deleted: 100, remaining: 50 });
    expect((await send('delete', `/client-imports/${imp.id}/clients`, admin).expect(200)).body.data).toEqual({ deleted: 50, remaining: 0 });
    await send('delete', `/client-imports/${imp.id}`, admin).expect(200);
    await send('delete', `/client-imports/${imp.id}/clients`, admin).expect(404);
  });

  it('deletes a selection of clients and skips ids already gone', async () => {
    const a = (await add({ name: 'A', phone: '9000000001' })).body.data;
    const b = (await add({ name: 'B', phone: '9000000002' })).body.data;
    expect((await send('post', '/clients/delete', admin, { ids: [a.id, b.id, 'gone'] }).expect(200)).body.data).toEqual({ deleted: 2 });
    await send('post', '/clients/delete', admin, { ids: [] }).expect(400);
  });
});
