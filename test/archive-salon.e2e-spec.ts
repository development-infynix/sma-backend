import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

let ctx: TestContext;
let adminCookie: string;

beforeAll(async () => {
  ctx = await createTestContext();
  adminCookie = await login(ctx, 'admin');
});
afterAll(async () => {
  await ctx?.close();
});

const archive = (id: string, cookie = adminCookie) =>
  ctx.http().delete(`${API}/salons/${id}`).set('Origin', ORIGIN).set('Cookie', cookie);

const bootstrapIds = async (cookie = adminCookie) => {
  const res = await ctx.http().get(`${API}/bootstrap`).set('Cookie', cookie).expect(200);
  return (res.body.data.salons as Array<{ id: string }>).map((s) => s.id);
};

describe('DELETE /salons/:id (archive)', () => {
  it.each(['rahul', 'anjali'] as const)('BR-04 refuses %s (not admin) with 403 FORBIDDEN', async (persona) => {
    const cookie = await login(ctx, persona);
    const res = await archive('s1', cookie);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('refuses a request without a session (401)', async () => {
    expect((await ctx.http().delete(`${API}/salons/s1`).set('Origin', ORIGIN)).status).toBe(401);
  });

  it('archives the salon: it leaves bootstrap but the row and its history stay', async () => {
    const res = await archive('s1').expect(200);
    expect(res.body.data).toEqual({ id: 's1', archived: true });

    expect(await bootstrapIds()).not.toContain('s1');
    const row = await ctx.db.query<{ archived: boolean; manager_id: string | null }>(
      "select archived, manager_id from salons where id = 's1'",
    );
    expect(row.rows[0]).toEqual({ archived: true, manager_id: null });
  });

  it('drops out of the manager and cluster manager scope too', async () => {
    expect(await bootstrapIds(await login(ctx, 'anjali'))).not.toContain('s1');
    expect(await bootstrapIds(await login(ctx, 'rahul'))).not.toContain('s1');
  });

  it('frees the manager, who can then be given another salon', async () => {
    const users = await ctx.http().get(`${API}/users`).set('Cookie', adminCookie).expect(200);
    const anjali = (users.body.data as Array<{ id: string; salons: unknown[] }>).find((u) => u.id === 'm1')!;
    expect(anjali.salons).toEqual([]);

    await ctx.http().post(`${API}/salons`).set('Origin', ORIGIN).set('Cookie', adminCookie)
      .send({ name: 'Vyttila', code: 'VYT', location: 'Kochi', managerId: 'm1' })
      .expect(201);
  });

  it('cannot archive or edit an archived salon again (404)', async () => {
    expect((await archive('s1')).status).toBe(404);
    const edit = await ctx.http().patch(`${API}/salons/s1`).set('Origin', ORIGIN).set('Cookie', adminCookie)
      .send({ name: 'Back' });
    expect(edit.status).toBe(404);
  });

  it('lets its code be used again, by one live salon at a time', async () => {
    const code = (await ctx.db.query<{ code: string }>("select code from salons where id = 's1'")).rows[0]!.code;
    const add = (name: string) =>
      ctx.http().post(`${API}/salons`).set('Origin', ORIGIN).set('Cookie', adminCookie).send({ name, code, location: 'Kochi' });
    const made = await Promise.all([add('Reuse A'), add('Reuse B')]);
    expect(made.map((res) => res.status).sort((a, b) => a - b)).toEqual([201, 409]);
    const id = made.find((res) => res.status === 201)!.body.data.id as string;

    const patch = (salon: string, body: object) =>
      ctx.http().patch(`${API}/salons/${salon}`).set('Origin', ORIGIN).set('Cookie', adminCookie).send(body);
    expect((await patch('s2', { code }).expect(409)).body.error.details).toEqual({ field: 'code' });
    await archive(id).expect(200);
    await patch('s2', { code }).expect(200);
    expect((await ctx.db.query('select 1 from salons where code = $1', [code])).rows).toHaveLength(3);
  });

  it('returns 404 NOT_FOUND for an unknown id', async () => {
    const res = await archive('nope').expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
