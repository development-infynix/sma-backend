import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { demoUsers } from './fixture.js';
import { API, createTestContext, login, type TestContext } from './harness.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx?.close();
});

type UserRow = { id: string; role: string; username: string; email: string | null; salons: Array<{ id: string; name: string }> };
const listAs = async (persona: 'admin' | 'rahul' | 'anjali' | 'sneha' | 'nisha') => {
  const cookie = await login(ctx, persona);
  return ctx.http().get(`${API}/users`).set('Cookie', cookie);
};

describe('GET /users', () => {
  it('admin sees every user, admin first, then cluster, managers, staff', async () => {
    const res = await listAs('admin');
    expect(res.status).toBe(200);
    const users = res.body.data as UserRow[];
    expect(users).toHaveLength(demoUsers.length);
    const rank = { admin: 0, hr: 1, cluster: 2, manager: 3, staff: 4 } as Record<string, number>;
    const ranks = users.map((u) => rank[u.role]!);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(ranks[0]).toBe(0);
  });

  it('lists each person\'s salons, and an empty list for an unallocated manager', async () => {
    const users = (await listAs('admin')).body.data as UserRow[];
    const byName = Object.fromEntries(users.map((u) => [u.username, u]));
    expect(byName.anjali!.salons).toEqual([{ id: 's1', name: 'Edappally' }]);
    expect(byName.rahul!.salons.map((s) => s.id).sort((a, b) => a.localeCompare(b))).toEqual(['s1', 's2', 's3']);
    expect(byName.sneha!.salons).toEqual([]);
    expect(byName.admin!.salons).toEqual([]);
  });

  it('includes each user email', async () => {
    const users = (await listAs('admin')).body.data as UserRow[];
    const byName = Object.fromEntries(users.map((u) => [u.username, u]));
    expect(byName.anjali!.email).toBe('anjali@example.com');
    expect(byName.admin!.email).toBe('admin@example.com');
  });

  it('never exposes password hashes', async () => {
    const res = await listAs('admin');
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);
  });

  it('BR-01 a cluster manager sees only the managers and staff of their own salons', async () => {
    const users = (await listAs('rahul')).body.data as UserRow[];
    expect(users.map((u) => u.id)).toEqual(expect.arrayContaining(['m1', 'm2', 'm3', 'st1', 'st2', 'st3']));
    expect(users).toHaveLength(6);
    expect(users.find((u) => u.id === 'st1')!.salons).toEqual([{ id: 's1', name: 'Edappally' }]);
  });

  it('BR-39 a salon manager sees only their own staff, and nobody when unallocated', async () => {
    const users = (await listAs('anjali')).body.data as UserRow[];
    expect(users.map((u) => u.id)).toEqual(['st1']);
    expect((await listAs('sneha')).body.data).toEqual([]);
  });

  it('BR-39 staff are refused with 403 FORBIDDEN', async () => {
    const res = await listAs('nisha');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('uses at most 3 SQL statements', async () => {
    const cookie = await login(ctx, 'admin');
    ctx.queries.reset();
    await ctx.http().get(`${API}/users`).set('Cookie', cookie).expect(200);
    expect(ctx.queries.count).toBeLessThanOrEqual(3);
  });
});
