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

const valid = { name: 'Aluva', code: 'ALV', location: 'Kochi' };

const create = (body: Record<string, unknown>, cookie = adminCookie) =>
  ctx.http().post(`${API}/salons`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);

type BootSalon = { id: string; name: string; code: string; location: string; managerName: string | null; clusterName: string | null };
const bootstrapSalons = async (persona: 'admin' | 'anjali' | 'sneha') => {
  const cookie = await login(ctx, persona);
  const res = await ctx.http().get(`${API}/bootstrap`).set('Cookie', cookie).expect(200);
  return res.body.data.salons as BootSalon[];
};

describe('POST /salons', () => {
  it('BR-04 admin creates a salon, which then appears unallocated in bootstrap', async () => {
    const res = await create(valid).expect(201);
    expect(res.body.data).toMatchObject({
      name: 'Aluva', code: 'ALV', location: 'Kochi', managerName: null, clusterName: null,
    });
    expect(typeof res.body.data.id).toBe('string');

    const salons = await bootstrapSalons('admin');
    expect(salons.map((s) => s.code)).toContain('ALV');
    expect(salons.find((s) => s.code === 'ALV')).toMatchObject({ managerName: null, clusterName: null });
  });

  it('stores the salon as active (not archived) with no manager', async () => {
    const row = await ctx.db.query<{ archived: boolean; manager_id: string | null }>(
      "select archived, manager_id from salons where code = 'ALV'",
    );
    expect(row.rows[0]).toEqual({ archived: false, manager_id: null });
  });

  it('trims the name and location, and upper-cases the code', async () => {
    const res = await create({ name: '  Fort Kochi ', code: ' fko ', location: ' Kochi ' }).expect(201);
    expect(res.body.data).toMatchObject({ name: 'Fort Kochi', code: 'FKO', location: 'Kochi' });
  });

  it('refuses a taken code with 409 CONFLICT naming the field', async () => {
    const res = await create({ ...valid, name: 'Aluva Two' }).expect(409);
    expect(res.body.error).toMatchObject({
      code: 'CONFLICT',
      message: 'That code is already used by another salon.',
      details: { field: 'code' },
    });
  });

  it('refuses a taken code regardless of case', async () => {
    const res = await create({ ...valid, code: 'alv' }).expect(409);
    expect(res.body.error.details).toEqual({ field: 'code' });
  });

  it.each([
    [{ ...valid, name: '' }, 'Enter a salon name.'],
    [{ ...valid, name: '   ' }, 'Enter a salon name.'],
    [{ ...valid, code: 'A' }, 'Code must be 2–6 letters or numbers.'],
    [{ ...valid, code: 'TOOLONG' }, 'Code must be 2–6 letters or numbers.'],
    [{ ...valid, code: 'A L' }, 'Code must be 2–6 letters or numbers.'],
    [{ ...valid, location: '' }, 'Enter a location.'],
    [{ code: 'NEW', location: 'Kochi' }, 'Enter a salon name.'],
  ])('rejects %j with 400 VALIDATION', async (body, message) => {
    const res = await create(body).expect(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.details.message).toContain(message);
  });

  it('refuses unknown fields (no smuggling an id, managerId or archived)', async () => {
    const res = await create({ ...valid, code: 'SMG', id: 's99', managerId: 'm1', archived: true }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION');
    const row = await ctx.db.query("select 1 from salons where code = 'SMG'");
    expect(row.rows).toHaveLength(0);
  });

  it.each(['rahul', 'anjali'] as const)('BR-04 refuses %s (not admin) with 403 FORBIDDEN', async (persona) => {
    const cookie = await login(ctx, persona);
    const res = await create({ ...valid, code: 'NPE' }, cookie).expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    const row = await ctx.db.query("select 1 from salons where code = 'NPE'");
    expect(row.rows).toHaveLength(0);
  });

  it('refuses a request without a session (401)', async () => {
    const res = await ctx.http().post(`${API}/salons`).set('Origin', ORIGIN).send({ ...valid, code: 'ANO' });
    expect(res.status).toBe(401);
  });

  it('does not add the new salon to a manager scoped to another salon (BR-01)', async () => {
    const salons = await bootstrapSalons('anjali');
    expect(salons.map((s) => s.code)).not.toContain('ALV');
    expect(salons.every((s) => s.name !== 'Aluva')).toBe(true);
  });

  describe('optional manager and cluster manager', () => {
    it('assigns both, so the salon shows up on the manager\'s next bootstrap', async () => {
      // Sneha (m6) runs no salon yet; Rahul (c1) already supervises a cluster.
      const res = await create({ name: 'Vyttila', code: 'VYT', location: 'Kochi', managerId: 'm6', clusterId: 'c1' })
        .expect(201);
      expect(res.body.data).toMatchObject({ managerName: 'Sneha Varghese', clusterName: 'Rahul Menon' });

      const row = await ctx.db.query<{ manager_id: string | null; cluster_id: string | null }>(
        "select manager_id, cluster_id from salons where code = 'VYT'",
      );
      expect(row.rows[0]).toEqual({ manager_id: 'm6', cluster_id: 'c1' });

      const mine = await bootstrapSalons('sneha');
      expect(mine.map((s) => s.code)).toContain('VYT');
    });

    it('lets a cluster manager supervise several salons', async () => {
      const res = await create({ name: 'Palarivattom', code: 'PLV', location: 'Kochi', clusterId: 'c1' })
        .expect(201);
      expect(res.body.data).toMatchObject({ managerName: null, clusterName: 'Rahul Menon' });
    });

    it('treats blank optional ids as not given', async () => {
      const res = await create({ name: 'Kaloor', code: 'KLR', location: 'Kochi', managerId: '', clusterId: '  ' })
        .expect(201);
      expect(res.body.data).toMatchObject({ managerName: null, clusterName: null });
    });

    it('BR-02 moves a manager who already runs a salon and reports the displaced one', async () => {
      // Fathima (m2) runs Kakkanad (s2).
      const res = await create({ name: 'Thrippunithura', code: 'TPA', location: 'Kochi', managerId: 'm2' })
        .expect(201);
      expect(res.body.data).toMatchObject({
        managerId: 'm2',
        displaced: { salonId: 's2', salonName: 'Kakkanad' },
      });
      const rows = await ctx.db.query("select code from salons where manager_id = 'm2'");
      expect(rows.rows).toEqual([{ code: 'TPA' }]);
    });

    it('moves nobody when the salon is refused', async () => {
      // Anjali (m1) runs Edappally (s1); the code EDP is taken.
      await create({ ...valid, code: 'EDP', managerId: 'm1' }).expect(409);
      const row = await ctx.db.query("select manager_id from salons where id = 's1'");
      expect(row.rows[0].manager_id).toBe('m1');
    });

    it('refuses an unknown manager or cluster manager with 400 VALIDATION', async () => {
      const badManager = await create({ name: 'X', code: 'XX1', location: 'Kochi', managerId: 'nobody' })
        .expect(400);
      expect(badManager.body.error.details.message).toEqual(['That salon manager does not exist.']);

      const badCluster = await create({ name: 'X', code: 'XX2', location: 'Kochi', clusterId: 'nobody' })
        .expect(400);
      expect(badCluster.body.error.details.message).toEqual(['That cluster manager does not exist.']);
    });

    it('refuses an account of the wrong role in each field', async () => {
      // Rahul is a cluster manager, not a salon manager.
      const wrongManager = await create({ name: 'X', code: 'XX3', location: 'Kochi', managerId: 'c1' })
        .expect(400);
      expect(wrongManager.body.error.details.message).toEqual([
        'Choose a salon manager; that account is not one.',
      ]);

      const wrongCluster = await create({ name: 'X', code: 'XX4', location: 'Kochi', clusterId: 'm2' })
        .expect(400);
      expect(wrongCluster.body.error.details.message).toEqual([
        'Choose a cluster manager; that account is not one.',
      ]);
    });

    it('refuses a disabled account (BR-03)', async () => {
      await ctx.db.query("update users set active = false where id = 'm5'");
      const res = await create({ name: 'X', code: 'XX5', location: 'Kochi', managerId: 'm5' }).expect(400);
      expect(res.body.error.details.message).toEqual(["That salon manager's account is disabled."]);
    });
  });
});
