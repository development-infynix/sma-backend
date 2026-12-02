import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, createTestContext, login, ORIGIN, type Persona, type TestContext } from './harness.js';

let ctx: TestContext;
let admin: string;
beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx, 'admin');
});
afterAll(async () => {
  await ctx?.close();
});

const patch = (id: string, body: object, cookie = admin) =>
  ctx.http().patch(`${API}/salons/${id}`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
const create = (body: object) =>
  ctx.http().post(`${API}/salons`).set('Origin', ORIGIN).set('Cookie', admin)
    .send({ name: 'Aluva', location: 'Kochi', ...body });

describe('salon opening hours', () => {
  it('are stored on create and shown in bootstrap to the salon\'s own people', async () => {
    await patch('s1', { openTime: '09:30', closeTime: '20:00' }).expect(200);
    for (const persona of ['admin', 'rahul', 'anjali', 'nisha'] as Persona[]) {
      const cookie = await login(ctx, persona);
      const res = await ctx.http().get(`${API}/bootstrap`).set('Cookie', cookie).expect(200);
      const salon = (res.body.data.salons as Array<{ id: string }>).find((s) => s.id === 's1');
      expect(salon).toMatchObject({ openTime: '09:30', closeTime: '20:00' });
    }
    const made = await create({ code: 'HR1', openTime: '10:00', closeTime: '21:30' }).expect(201);
    expect(made.body.data).toMatchObject({ openTime: '10:00', closeTime: '21:30' });
  });

  it('are optional, and a blank on create counts as not given', async () => {
    const res = await create({ code: 'HR2', openTime: '' }).expect(201);
    expect(res.body.data).toMatchObject({ openTime: null, closeTime: null });
  });

  it('change one at a time, and null or blank clears one', async () => {
    await patch('s2', { openTime: '09:00', closeTime: '19:00' }).expect(200);
    const later = await patch('s2', { closeTime: '20:30' }).expect(200);
    expect(later.body.data).toMatchObject({ openTime: '09:00', closeTime: '20:30' });
    const cleared = await patch('s2', { openTime: null, closeTime: '' }).expect(200);
    expect(cleared.body.data).toMatchObject({ openTime: null, closeTime: null });
  });

  it('are left alone when not sent', async () => {
    await patch('s3', { openTime: '08:00', closeTime: '18:00' }).expect(200);
    const res = await patch('s3', { location: 'Ernakulam' }).expect(200);
    expect(res.body.data).toMatchObject({ openTime: '08:00', closeTime: '18:00' });
  });

  it('closing must be after opening, also against the saved time', async () => {
    const message = 'Closing time must be after opening time.';
    for (const closeTime of ['09:00', '10:00']) {
      const res = await create({ code: 'HR3', openTime: '10:00', closeTime }).expect(400);
      expect(res.body.error.details.message).toEqual([message]);
    }
    const res = await patch('s3', { closeTime: '07:00' }).expect(400);
    expect(res.body.error.details.message).toEqual([message]);
  });

  it.each(['9:30', '24:00', '09:60', '9am', '09:30:00', 930])('refuses %j as a time', async (value) => {
    await create({ code: 'HR4', openTime: value }).expect(400);
    await patch('s3', { closeTime: value }).expect(400);
  });

  it('BR-04 only admin may change them', async () => {
    for (const persona of ['rahul', 'anjali', 'nisha'] as Persona[]) {
      await patch('s1', { openTime: '06:00' }, await login(ctx, persona)).expect(403);
    }
  });

  it('the database refuses bad hours too', async () => {
    await expect(ctx.db.query("update salons set open_time = '25:00' where id = 's4'")).rejects.toThrow(/open_time_check/);
    await expect(
      ctx.db.query("update salons set open_time = '10:00', close_time = '09:00' where id = 's4'"),
    ).rejects.toThrow(/hours_check/);
  });
});
