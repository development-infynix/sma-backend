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

const patch = (id: string, body: Record<string, unknown>, cookie = adminCookie) =>
  ctx.http().patch(`${API}/salons/${id}`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);

type Salon = {
  id: string;
  name: string;
  code: string;
  location: string;
  managerName: string | null;
  clusterName: string | null;
};

const bootstrapSalons = async () => {
  const res = await ctx.http().get(`${API}/bootstrap`).set('Cookie', adminCookie).expect(200);
  return res.body.data.salons as Salon[];
};

describe('PATCH /salons/:id', () => {
  it('BR-04 admin edits a salon and bootstrap reflects it', async () => {
    const res = await patch('s5', {
      name: '  Beach Road Calicut ',
      code: ' brc ',
      location: ' Kozhikode ',
    }).expect(200);

    expect(res.body.data).toMatchObject({
      id: 's5',
      name: 'Beach Road Calicut',
      code: 'BRC',
      location: 'Kozhikode',
      managerName: 'Nikhil Thomas',
      clusterName: 'Divya Nair',
    });

    const salons = await bootstrapSalons();
    expect(salons.find((salon) => salon.id === 's5')).toMatchObject({
      name: 'Beach Road Calicut',
      code: 'BRC',
    });
  });

  it('changes only the fields that are sent', async () => {
    const before = (await bootstrapSalons()).find((salon) => salon.id === 's4')!;
    const res = await patch('s4', { name: 'Kowdiar Hills' }).expect(200);

    expect(res.body.data).toMatchObject({
      name: 'Kowdiar Hills',
      code: before.code,
      location: before.location,
      managerName: before.managerName,
      clusterName: before.clusterName,
    });
  });

  it('reallocates the manager and the cluster manager', async () => {
    // Sneha (m6) runs nothing yet; Meera (m4) keeps Kowdiar through the seed.
    const res = await patch('s4', { managerId: 'm6' }).expect(200);
    expect(res.body.data).toMatchObject({ managerName: 'Sneha Varghese' });

    const row = await ctx.db.query<{ manager_id: string | null }>(
      "select manager_id from salons where id = 's4'",
    );
    expect(row.rows[0]!.manager_id).toBe('m6');

    // Meera is freed, so she can take another salon on the next edit.
    const freed = await patch('s1', { managerId: 'm4' }).expect(200);
    expect(freed.body.data).toMatchObject({ managerName: 'Meera Pillai' });
  });

  it('frees the allocations when they are sent as null or blank', async () => {
    const res = await patch('s4', { managerId: null, clusterId: '  ' }).expect(200);
    expect(res.body.data).toMatchObject({ managerName: null, clusterName: null });

    const row = await ctx.db.query<{ manager_id: string | null; cluster_id: string | null }>(
      "select manager_id, cluster_id from salons where id = 's4'",
    );
    expect(row.rows[0]).toEqual({ manager_id: null, cluster_id: null });
  });

  it('refuses a manager who already runs another salon with 409 CONFLICT naming the field', async () => {
    // Meera (m4) was moved onto Edappally (s1) above, so she is already taken.
    const res = await patch('s2', { managerId: 'm4' }).expect(409);
    expect(res.body.error).toMatchObject({
      code: 'CONFLICT',
      message: 'That manager already runs another salon. Pick someone else, or edit that salon.',
      details: { field: 'managerId' },
    });

    const row = await ctx.db.query<{ manager_id: string | null }>(
      "select manager_id from salons where id = 's2'",
    );
    expect(row.rows[0]!.manager_id).toBe('m2');
  });

  it('keeps its own manager without a conflict', async () => {
    const res = await patch('s1', { managerId: 'm4', name: 'Edappally Main' }).expect(200);
    expect(res.body.data).toMatchObject({ managerName: 'Meera Pillai', name: 'Edappally Main' });

    const again = await patch('s1', { managerId: 'm4', location: 'Kochi City' }).expect(200);
    expect(again.body.data).toMatchObject({ managerName: 'Meera Pillai', location: 'Kochi City' });
  });

  it('edits a salon whose current manager has since been disabled (only changed allocations are checked)', async () => {
    await ctx.db.query("update users set active = false where id = 'm4'");
    try {
      const res = await patch('s1', { managerId: 'm4', name: 'Edappally' }).expect(200);
      expect(res.body.data).toMatchObject({ managerId: 'm4', name: 'Edappally' });
    } finally {
      await ctx.db.query("update users set active = true where id = 'm4'");
    }
  });

  it('refuses a taken code with 409 CONFLICT naming the field', async () => {
    const res = await patch('s3', { code: 'EDP' }).expect(409);
    expect(res.body.error).toMatchObject({
      code: 'CONFLICT',
      message: 'That code is already used by another salon.',
      details: { field: 'code' },
    });
  });

  it('accepts its own code unchanged', async () => {
    const res = await patch('s3', { code: 'PNG', name: 'Panampilly' }).expect(200);
    expect(res.body.data).toMatchObject({ code: 'PNG', name: 'Panampilly' });
  });

  it.each([
    [{ name: '   ' }, 'Enter a salon name.'],
    [{ code: 'A' }, 'Code must be 2–6 letters or numbers.'],
    [{ code: 'TOOLONG' }, 'Code must be 2–6 letters or numbers.'],
    [{ location: '' }, 'Enter a location.'],
    [{ managerId: 'nobody' }, 'That salon manager does not exist.'],
    [{ clusterId: 'nobody' }, 'That cluster manager does not exist.'],
    [{ managerId: 'c1' }, 'Choose a salon manager; that account is not one.'],
    [{ clusterId: 'm2' }, 'Choose a cluster manager; that account is not one.'],
  ])('rejects %j with 400 VALIDATION', async (body, message) => {
    const res = await patch('s3', body).expect(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.details.message).toContain(message);
  });

  it('refuses a disabled account (BR-03)', async () => {
    await ctx.db.query("update users set active = false where id = 'm5'");
    const res = await patch('s3', { managerId: 'm5' }).expect(400);
    expect(res.body.error.details.message).toEqual(["That salon manager's account is disabled."]);
  });

  it('refuses unknown fields (no id, archived or createdAt smuggling)', async () => {
    const res = await patch('s3', { name: 'Fine', id: 's9', archived: true }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION');

    const row = await ctx.db.query<{ archived: boolean; name: string }>(
      "select archived, name from salons where id = 's3'",
    );
    expect(row.rows[0]).toEqual({ archived: false, name: 'Panampilly' });
  });

  it('returns 404 NOT_FOUND for an unknown id', async () => {
    const res = await patch('nobody', { name: 'Ghost' }).expect(404);
    expect(res.body.error).toMatchObject({
      code: 'NOT_FOUND',
      message: 'That salon no longer exists.',
    });
  });

  it.each(['rahul', 'anjali'] as const)('BR-04 refuses %s (not admin) with 403 FORBIDDEN', async (persona) => {
    const cookie = await login(ctx, persona);
    const res = await patch('s3', { name: 'Hijacked' }, cookie).expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');

    const row = await ctx.db.query<{ name: string }>("select name from salons where id = 's3'");
    expect(row.rows[0]!.name).not.toBe('Hijacked');
  });

  it('refuses a request without a session (401)', async () => {
    const res = await ctx.http().patch(`${API}/salons/s3`).set('Origin', ORIGIN).send({ name: 'X' });
    expect(res.status).toBe(401);
  });
});
