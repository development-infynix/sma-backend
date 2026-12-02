import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API, createTestContext, login, ORIGIN, sessionCookie, type TestContext } from './harness.js';

let ctx: TestContext;
let admin: string;
let cluster: string; // Rahul (c1): s1, s2, s3
let manager: string; // Anjali (m1): s1
let staff: string; // Nisha (st1): s1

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
  await ctx.db.query(`update users set role = 'staff', active = true, salon_id = 's' || substr(id, 3) where id like 'st%'`);
});

const send = (method: 'post' | 'patch' | 'delete', path: string, cookie: string, body: object = {}) =>
  ctx.http()[method](API + path).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
let n = 0;
const person = (extra: object = {}) => {
  n += 1;
  return { name: 'New Staff', role: 'staff', username: `newstaff${n}`, password: 'Staff@1234', ...extra };
};
/** A new staff member in s1, signed in (their own session, untouched by other tests). */
const freshStaff = async () => {
  const input = person();
  await send('post', '/users', manager, input).expect(201);
  const res = await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN)
    .send({ username: input.username, password: input.password }).expect(200);
  return sessionCookie(res);
};
const salonOf = async (id: string) =>
  (await ctx.db.query<{ salon_id: string | null }>('select salon_id from users where id = $1', [id])).rows[0]!.salon_id;

describe('BR-39 creating staff', () => {
  it('a salon manager\'s new staff land in their own salon, and can sign in', async () => {
    const input = person();
    const res = await send('post', '/users', manager, input).expect(201);
    expect(res.body.data).toMatchObject({ role: 'staff', salons: [{ id: 's1', name: 'Edappally' }] });
    const signIn = await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN)
      .send({ username: input.username, password: input.password }).expect(200);
    expect(signIn.body.data.user).toMatchObject({ role: 'staff', salonIds: ['s1'], clusterSalonIds: [] });
  });

  it('a salon manager cannot add staff to another salon', async () => {
    const res = await send('post', '/users', manager, person({ salonId: 's2' })).expect(403);
    expect(res.body.error.code).toBe('OUT_OF_SCOPE');
  });

  it('an unallocated salon manager cannot add staff', async () => {
    const res = await send('post', '/users', await login(ctx, 'sneha'), person()).expect(400);
    expect(res.body.error.message).toBe('You are not allocated to a salon yet.');
  });

  it('a cluster manager chooses one of their salons', async () => {
    await send('post', '/users', cluster, person()).expect(400);
    const foreign = await send('post', '/users', cluster, person({ salonId: 's4' })).expect(403);
    expect(foreign.body.error.code).toBe('OUT_OF_SCOPE');
    const ok = await send('post', '/users', cluster, person({ salonId: 's3' })).expect(201);
    expect(ok.body.data.salons[0].id).toBe('s3');
  });

  it('admin may leave the salon empty, but not use an unknown one', async () => {
    const none = await send('post', '/users', admin, person()).expect(201);
    expect(none.body.data.salons).toEqual([]);
    await send('post', '/users', admin, person({ salonId: 'nowhere' })).expect(400);
  });

  it.each(['manager', 'cluster'])('only admin creates a %s', async (role) => {
    for (const cookie of [manager, cluster]) {
      const res = await send('post', '/users', cookie, person({ role })).expect(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });

  it('a salon is refused for anyone who is not staff', async () => {
    await send('post', '/users', admin, person({ role: 'manager', salonId: 's1' })).expect(400);
  });

  it('staff cannot create anyone', async () => {
    await send('post', '/users', staff, person()).expect(403);
  });
});

describe('BR-39 managing staff', () => {
  const actions: Array<[string, string, object]> = [
    ['edit', '', { phone: '90000 00001' }],
    ['deactivate', '/active', { active: false }],
    ['reset password', '/password', { password: 'Fresh@1234' }],
  ];

  it.each(actions)('%s: own manager, cluster manager and admin may', async (_what, path, body) => {
    for (const cookie of [manager, cluster, admin]) {
      await send('patch', `/users/st1${path}`, cookie, body).expect(200);
    }
  });

  it.each(actions)('%s: staff of another salon or cluster are OUT_OF_SCOPE', async (_what, path, body) => {
    const other = await send('patch', `/users/st2${path}`, manager, body).expect(403);
    expect(other.body.error.code).toBe('OUT_OF_SCOPE');
    const far = await send('patch', `/users/st4${path}`, cluster, body).expect(403);
    expect(far.body.error.code).toBe('OUT_OF_SCOPE');
  });

  it.each(actions)('%s: managers, cluster managers and admin are never theirs to change', async (_what, path, body) => {
    for (const cookie of [manager, cluster]) {
      for (const id of ['m1', 'm2', 'c1', 'u_admin']) {
        const res = await send('patch', `/users/${id}${path}`, cookie, body).expect(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }
    }
  });

  it.each(actions)('%s: unallocated staff are admin only', async (_what, path, body) => {
    await ctx.db.query("update users set salon_id = null where id = 'st3'");
    await send('patch', `/users/st3${path}`, cluster, body).expect(403);
    await send('patch', `/users/st3${path}`, admin, body).expect(200);
  });

  it.each(actions)('%s: staff cannot', async (_what, path, body) => {
    const cookie = await freshStaff();
    await send('patch', `/users/st1${path}`, cookie, body).expect(403);
  });

  it.each(['manager', 'cluster', 'admin'])('nobody but admin can change a role (to %s)', async (role) => {
    for (const cookie of [manager, cluster]) {
      await send('patch', '/users/st1', cookie, { role }).expect(403);
    }
    const row = await ctx.db.query("select role from users where id = 'st1'");
    expect(row.rows[0].role).toBe('staff');
  });

  it('a former manager loses control as soon as they are replaced', async () => {
    const fathima = await login(ctx, 'fathima');
    await send('patch', '/users/st2', fathima, { phone: '1' }).expect(200);
    await ctx.db.query("update salons set manager_id = null where id = 's2'");
    try {
      await send('patch', '/users/st2', fathima, { phone: '2' }).expect(403);
    } finally {
      await ctx.db.query("update salons set manager_id = 'm2' where id = 's2'");
    }
  });
});

describe('BR-39 moving staff', () => {
  it('a cluster manager moves staff between their own salons only', async () => {
    const res = await send('patch', '/users/st1', cluster, { salonId: 's2' }).expect(200);
    expect(res.body.data.salons).toEqual([{ id: 's2', name: 'Kakkanad' }]);
    await send('patch', '/users/st1', cluster, { salonId: 's4' }).expect(403);
    await send('patch', '/users/st1', cluster, { salonId: null }).expect(400);
    expect(await salonOf('st1')).toBe('s2');
  });

  it('a salon manager cannot move or release staff', async () => {
    await send('patch', '/users/st1', manager, { salonId: 's2' }).expect(403);
    await send('patch', '/users/st1', manager, { salonId: null }).expect(403);
    // Sending the same salon is not a move.
    await send('patch', '/users/st1', manager, { salonId: 's1', phone: '3' }).expect(200);
    expect(await salonOf('st1')).toBe('s1');
  });

  it('admin moves anyone anywhere, or leaves them without a salon', async () => {
    await send('patch', '/users/st1', admin, { salonId: 's5' }).expect(200);
    const res = await send('patch', '/users/st1', admin, { salonId: '' }).expect(200);
    expect(res.body.data.salons).toEqual([]);
  });

  it('staff stay with the salon when its manager changes', async () => {
    await send('patch', '/salons/s1', admin, { managerId: 'm6' }).expect(200);
    expect(await salonOf('st1')).toBe('s1');
    await send('patch', '/salons/s1', admin, { managerId: 'm1' }).expect(200);
  });
});

describe('BR-03 deactivation and role changes for staff', () => {
  it('deactivated staff keep their salon, so their manager can bring them back', async () => {
    const fathima = await login(ctx, 'fathima');
    const off = await send('patch', '/users/st2/active', fathima, { active: false }).expect(200);
    expect(off.body.data).toMatchObject({ active: false, salons: [{ id: 's2' }] });
    const blocked = await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN)
      .send({ username: 'manu', password: 'Manu@1234' });
    expect(blocked.body.error.code).toBe('ACCOUNT_DISABLED');
    await send('patch', '/users/st2', admin, { salonId: 's3' }).expect(400);
    await send('patch', '/users/st2/active', fathima, { active: true }).expect(200);
    await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN)
      .send({ username: 'manu', password: 'Manu@1234' }).expect(200);
  });

  it('promoting staff clears their salon; a manager made staff gives up theirs', async () => {
    const up = await send('patch', '/users/st5', admin, { role: 'manager' }).expect(200);
    expect(up.body.data).toMatchObject({ role: 'manager', salons: [] });
    expect(await salonOf('st5')).toBeNull();

    const down = await send('patch', '/users/m5', admin, { role: 'staff', salonId: 's5' }).expect(200);
    expect(down.body.data).toMatchObject({ role: 'staff', salons: [{ id: 's5' }] });
    const salon = await ctx.db.query("select manager_id from salons where id = 's5'");
    expect(salon.rows[0].manager_id).toBeNull();
  });

  it('staff cannot be allocated to run a salon', async () => {
    await send('patch', '/salons/s5', admin, { managerId: 'st1' }).expect(400);
    await send('patch', '/salons/s5', admin, { clusterId: 'st1' }).expect(400);
  });

  it('archiving a salon leaves its staff without one', async () => {
    await send('delete', '/salons/s4', admin).expect(200);
    expect(await salonOf('st4')).toBeNull();
    await send('patch', '/users/st4', admin, { salonId: 's4' }).expect(400);
  });

  it('the database refuses a salon on anyone but staff', async () => {
    await expect(ctx.db.query("update users set salon_id = 's1' where id = 'm1'")).rejects.toThrow(/users_salon_staff_check/);
  });

  it('staff cannot touch salons', async () => {
    const cookie = await freshStaff();
    await send('patch', '/salons/s1', cookie, { name: 'X' }).expect(403);
  });
});
