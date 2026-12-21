import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, todayInKolkata } from '../src/common/dates.js';
import { API, createTestContext, login, type Persona, type TestContext } from './harness.js';

let ctx: TestContext;
let admin: string;
const today = todayInKolkata();
const month = today.slice(0, 7);
const lastMonth = addDays(`${month}-01`, -1);

const read = (cookie = admin, query = '') => ctx.http().get(`${API}/dashboard${query}`).set('Cookie', cookie);

async function pay(id: string, client: string, salon: string, on: string, service: number, product: number, method = 'cash', status = 'paid') {
  await ctx.db.query(
    `insert into payments (id, salon_id, client_id, paid_on, service, product, method, status, cancelled_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, case when $8 = 'cancelled' then now() end)`,
    [id, salon, client, on, service, product, method, status],
  );
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx, 'admin');
  await ctx.db.query(
    `insert into clients (id, name, phone, source) values ('k1', 'Asha', '9847000001', 'manual'), ('k2', 'Bina', '9847000002', 'manual')`,
  );
  await ctx.db.query(`insert into sales_targets (salon_id, month, service, product) values ('s1', $1, 1000, 500)`, [`${month}-01`]);
  await pay('p1', 'k1', 's1', lastMonth, 300, 0);
  await pay('p2', 'k1', 's1', today, 200, 100, 'upi');
  await pay('p3', 'k2', 's2', today, 50, 0);
  await pay('p4', 'k2', 's2', today, 999, 0, 'card', 'cancelled');
  await ctx.db.query(
    `insert into leaves (id, person_id, applied_by, salon_id, type, from_date, to_date, status, decided_at)
     values ('l1', 'st1', 'st1', 's1', 'casual', $1, $1, 'approved', now()), ('l2', 'st2', 'st2', 's2', 'casual', $1, $1, 'hr_approved', null)`,
    [today],
  );
  await ctx.db.query(
    `insert into deep_cleans (id, salon_id, date, created_by) values ('d1', 's1', $1, 'u_admin'), ('d2', 's2', $2, 'u_admin')`,
    [addDays(today, -1), addDays(today, 3)],
  );
  await ctx.db.query(
    `insert into calendar_events (id, type, title, status, starts_at, ends_at, created_by, assignee_id, priority)
     values ('t1', 'task', 'Shelf count', 'on_review', now() - interval '2 days', now() - interval '1 day', 'u_admin', 'm1', 'normal'),
            ('t2', 'task', 'Price list', 'assigned', now() - interval '2 days', now() - interval '1 day', 'c1', 'm1', 'normal')`,
  );
});
afterAll(async () => {
  await ctx?.close();
});

describe('Dashboard', () => {
  it.each(['anjali', 'nisha', 'leela'] as Persona[])('is not for %s', async (persona) => {
    await read(await login(ctx, persona)).expect(403);
  });

  it('adds up the month, without cancelled payments', async () => {
    const { data } = (await read().expect(200)).body;
    expect(data).toMatchObject({ today, month, targets: { service: 1000, product: 500 } });
    expect(data.days).toEqual([{ date: today, service: 250, product: 100, payments: 2 }]);
    expect(data.lastMonth).toEqual([{ date: lastMonth, total: 300 }]);
    expect(data.methods).toEqual([{ method: 'cash', total: 50, payments: 1 }, { method: 'upi', total: 300, payments: 1 }]);
    expect(data.salons).toHaveLength(5);
    expect(data.salons.find((salon: { id: string }) => salon.id === 's1')).toMatchObject({ target: 1500, service: 200, product: 100, payments: 1, staff: 1 });
    expect(data.clients).toEqual({ total: 2, added: 2 });
  });

  it('says what waits and what is late', async () => {
    const { data } = (await read().expect(200)).body;
    expect(data.leaves.away.map((leave: { id: string }) => leave.id)).toEqual(['l1']);
    expect(data.leaves).toMatchObject({ forAdmin: 1, forHr: 0 });
    expect(data.tasks).toEqual({ toAnswer: 1, failed: 1, open: 2 });
    expect(data.deepCleans.open.map((clean: { id: string; status: string }) => [clean.id, clean.status])).toEqual([['d1', 'overdue'], ['d2', 'upcoming']]);
    expect(data.contests).toEqual([]);
    // Salons made today in the fixture: one day each.
    expect(data.checklists.days).toHaveLength(5);
  });

  it("gives a cluster manager their salons alone", async () => {
    const rahul = await login(ctx, 'rahul');
    const own = (await ctx.db.query<{ id: string }>(`select id from salons where cluster_id = 'c1' and not archived order by id`)).rows.map((row) => row.id);
    expect(own).toContain('s1');
    const other = (await ctx.db.query<{ id: string }>(`select id from salons where cluster_id is distinct from 'c1' and not archived limit 1`)).rows[0]!.id;
    await ctx.db.query(`insert into clients (id, name, phone, source) values ('k3', 'Cini', '9847000003', 'manual')`);
    await pay('p9', 'k3', other, today, 7777, 0);
    await ctx.db.query(
      `insert into leaves (id, person_id, applied_by, salon_id, type, from_date, to_date, status, reason)
       values ('l8', 'st1', 'st1', 's1', 'casual', $1, $1, 'pending', 'Family function'),
              ('l9', 'st1', 'st1', $2, 'casual', $1, $1, 'pending', 'Elsewhere'),
              ('l10', 'c1', 'c1', null, 'casual', $1, $1, 'pending', 'Own')`,
      [addDays(today, 5), other],
    );
    const { data } = (await read(rahul).expect(200)).body;
    expect(data.role).toBe('cluster');
    expect(data.salons.map((salon: { id: string }) => salon.id).sort()).toEqual(own);
    expect(JSON.stringify(data)).not.toContain('7777');
    expect(data.checklists.days.every((day: { salonId: string }) => own.includes(day.salonId))).toBe(true);
    expect(data.team).toMatchObject({ cluster: 0, hr: 0 });
    // DB2: those who paid at their salons, not the directory of 3.
    const paid = (await ctx.db.query<{ n: number }>(
      `select count(distinct client_id)::int as n from payments where status = 'paid' and salon_id = any($1::text[])`, [own])).rows[0]!.n;
    expect(data.clients.total).toBe(paid);
    expect(data.clients.total).toBeLessThan(3);
    // DB1: the reason, for their salons' people only.
    const waiting = data.leaves.waiting.map((leave: { id: string }) => leave.id);
    expect(waiting).toContain('l8');
    expect(waiting).not.toContain('l9');
    expect(waiting).not.toContain('l10');
    expect(data.leaves.waiting.find((leave: { id: string }) => leave.id === 'l8')).toMatchObject({ reason: 'Family function', waitingFor: 'hr' });
    // DB3: the task they gave; not admin's to the same manager.
    expect(data.tasks).toEqual({ toAnswer: 0, failed: 1, open: 1 });
  });

  it('counts the reports at their own step', async () => {
    const rahul = await login(ctx, 'rahul');
    await ctx.db.query(
      `insert into reports (id, created_by, salon_id, report_date, reports) values
         ('r1', 'st1', 's1', $1, '["a"]'), ('r2', 'm1', 's1', $1, '["b"]'), ('r3', 'st2', 's1', $1, '["c"]')`,
      [today],
    );
    // r1: the cluster manager's turn; r2: approved by them, now admin's; r3: still with the salon manager.
    await ctx.db.query(
      `insert into report_steps (report_id, level, position, approved_at) values
         ('r1', 'cluster', 1, null), ('r1', 'admin', 2, null), ('r2', 'cluster', 1, now()), ('r2', 'admin', 2, null),
         ('r3', 'manager', 1, null), ('r3', 'cluster', 2, null)`,
    );
    expect((await read(rahul).expect(200)).body.data.reports.toApprove).toBe(1);
    expect((await read().expect(200)).body.data.reports.toApprove).toBe(1);
  });

  it('leaves out what their menus do not show', async () => {
    const rahul = await login(ctx, 'rahul');
    const before = (await ctx.db.query<{ menu: string }>(`select menu from role_menus where role = 'cluster'`)).rows.map((row) => row.menu);
    await ctx.db.query(`delete from role_menus where role = 'cluster' and menu <> 'calendar'`);
    try {
      const { data } = (await read(rahul).expect(200)).body;
      expect(data.menus).toEqual(['calendar']);
      expect(data.targets).toEqual({ service: 0, product: 0 });
      expect(data).toMatchObject({ days: [], lastMonth: [], methods: [], contests: [], clients: { total: 0, added: 0 } });
      expect(data.salons.every((salon: { target: number; service: number; payments: number }) => !salon.target && !salon.service && !salon.payments)).toBe(true);
      expect(data.checklists).toEqual({ days: [], toApprove: 0 });
      expect(data.deepCleans).toEqual({ open: [], approved: 0 });
      expect(data.leaves).toEqual({ away: [], waiting: [], forAdmin: 0, forHr: 0 });
      expect(data.tasks.open).toBe(1);
    } finally {
      await ctx.db.query(`insert into role_menus (role, menu) select 'cluster', unnest($1::text[]) on conflict do nothing`, [before]);
    }
  });

  it('reads an earlier month, but not a coming one', async () => {
    const { data } = (await read(admin, `?month=${lastMonth.slice(0, 7)}`).expect(200)).body;
    expect(data.days).toEqual([{ date: lastMonth, service: 300, product: 0, payments: 1 }]);
    expect(data.targets).toEqual({ service: 0, product: 0 });
    await read(admin, `?month=${addDays(`${month}-01`, 40).slice(0, 7)}`).expect(400);
    await read(admin, '?month=2026').expect(400);
  });
});

describe("A salon manager's dashboard", () => {
  const salon = (cookie: string) => ctx.http().get(`${API}/dashboard/salon`).set('Cookie', cookie);

  it.each(['admin', 'rahul', 'nisha'] as Persona[])('is not for %s', async (persona) => {
    await salon(await login(ctx, persona)).expect(403);
  });

  it('is their salon and their own work', async () => {
    const anjali = await login(ctx, 'anjali');
    const inTwoDays = `${addDays(today, 2)}T10:00:00+05:30`;
    await ctx.db.query(
      `insert into calendar_events (id, type, title, status, starts_at, ends_at, created_by, assignee_id, priority)
       values ('t5', 'task', 'Stock count', 'assigned', now(), $1, 'm1', 'st1', 'normal'),
              ('t6', 'task', 'Done already', 'completed', now(), $1, 'm1', 'st1', 'normal'),
              ('t7', 'task', 'Not theirs', 'assigned', now(), $1, 'c1', 'st2', 'normal')`,
      [inTwoDays],
    );
    const { data } = (await salon(anjali).expect(200)).body;
    expect(data.salon.id).toBe('s1');
    expect(data.checklist.day).toMatchObject({ salonId: 's1', date: today });
    expect(data.checklist.days.at(-1).date).toBe(today);
    expect(data.sales).toMatchObject({ month, target: 1500, total: 300, today: 300 });
    // r1 by st1 and r2 by m1 today; r3 is st2's, waiting for this manager.
    expect(data.team).toEqual([expect.objectContaining({ id: 'st1', reported: true, leave: { from: today, to: today, half: 'full' } })]);
    expect(data.report.filed.chain.map((step: { level: string; approvedAt: string | null }) => [step.level, Boolean(step.approvedAt)])).toEqual([['cluster', true], ['admin', false]]);
    expect(data.reportsToApprove).toBe(1);
    expect(data.deepCleans.map((clean: { id: string }) => clean.id)).toEqual(['d1']);
    expect(data.events.soon.map((event: { id: string }) => event.id)).toEqual(['t5']);
    expect(data.events).toMatchObject({ failed: 1, toAnswer: 0 });
  });

  it('shows the notices still in force, newest first', async () => {
    await ctx.db.query(
      `insert into calendar_events (id, type, kind, title, description, status, starts_at, ends_at, created_by, audience_all, created_at)
       values ('n1', 'announcement', 'notice', 'Old', 'x', 'published', now(), now(), 'u_admin', true, now() - interval '2 hours'),
              ('n2', 'announcement', 'notice', 'New', 'x', 'published', now(), now(), 'u_admin', true, now() - interval '1 hour'),
              ('n3', 'announcement', 'notice', 'Withdrawn', 'x', 'revoked', now(), now(), 'u_admin', true, now())`,
    );
    const { data } = (await salon(await login(ctx, 'anjali')).expect(200)).body;
    expect(data.notices.map((event: { id: string }) => event.id)).toEqual(['n2', 'n1']);
    expect(data.notices[0].acknowledgement).toMatchObject({ canAcknowledge: true, mine: null });
  });

  it('leaves out what their menus do not show', async () => {
    const before = (await ctx.db.query<{ menu: string }>(`select menu from role_menus where role = 'manager'`)).rows.map((row) => row.menu);
    await ctx.db.query(`delete from role_menus where role = 'manager'`);
    try {
      const { data } = (await salon(await login(ctx, 'anjali')).expect(200)).body;
      expect(data).toMatchObject({ checklist: null, report: null, deepCleans: null, events: null, notices: null, sales: null, reportsToApprove: 0 });
      expect(data.team).toEqual([expect.objectContaining({ id: 'st1', reported: null, leave: null })]);
    } finally {
      await ctx.db.query(`insert into role_menus (role, menu) select 'manager', unnest($1::text[]) on conflict do nothing`, [before]);
    }
  });
});

describe("A staff member's dashboard", () => {
  const mine = (cookie: string) => ctx.http().get(`${API}/dashboard/mine`).set('Cookie', cookie);

  it.each(['admin', 'rahul', 'anjali', 'leela'] as Persona[])('is not for %s', async (persona) => {
    await mine(await login(ctx, persona)).expect(403);
  });

  it('is only their own work', async () => {
    const before = (await ctx.db.query<{ menu: string }>(`select menu from role_menus where role = 'staff'`)).rows.map((row) => row.menu);
    await ctx.db.query(`insert into role_menus (role, menu) select 'staff', unnest(array['deepclean', 'calendar', 'notices', 'contests', 'leaves', 'reports']) on conflict do nothing`);
    await ctx.db.query(`insert into settings (key, value) values ('points_stars', '{"points":100,"hike":{"on":false,"stars":null}}') on conflict (key) do update set value = excluded.value`);
    await ctx.db.query(
      `insert into point_awards (id, user_id, salon_id, source, source_id, label, points, earned_on)
       values ('pa1', 'st1', 's1', 'checklist', 'pa1', 'Hygiene', 30, $1), ('pa2', 'st1', 's1', 'checklist', 'pa2', 'Hygiene', 10, $1),
              ('pa3', 'st1', 's1', 'deepclean', 'pa3', 'Deep clean', 5, $1), ('pa4', 'st2', 's2', 'checklist', 'pa4', 'Hygiene', 70, $1)`,
      [today],
    );
    await ctx.db.query(
      `insert into calendar_events (id, type, title, status, starts_at, ends_at, created_by, assignee_id, priority)
       values ('q1', 'task', 'Wash towels', 'assigned', now(), $1, 'm1', 'st1', 'normal'), ('q2', 'task', 'Not theirs', 'assigned', now(), $1, 'c1', 'st2', 'normal')`,
      [`${addDays(today, 3)}T10:00:00+05:30`],
    );
    await ctx.db.query(
      `insert into contests (id, title, kind, start_date, end_date, join_by, created_by)
       values ('k1', 'Shampoo week', 'product', $1, $2, $2, 'u_admin'), ('k2', 'Open to join', 'service', $1, $2, $2, 'u_admin')`,
      [addDays(today, -1), addDays(today, 5)],
    );
    await ctx.db.query(`insert into contest_tasks (id, contest_id, position, title, target_qty) values ('kt1', 'k1', 1, 'Argan', 2), ('kt2', 'k1', 2, 'Keratin', 1), ('kt3', 'k2', 1, 'Spa', 1)`);
    await ctx.db.query(`insert into contest_participants (contest_id, user_id, salon_id) values ('k1', 'st1', 's1'), ('k1', 'm1', 's1')`);
    await ctx.db.query(`insert into contest_entries (id, contest_id, task_id, user_id, salon_id, date) values ('ke1', 'k1', 'kt1', 'st1', 's1', $1)`, [today]);
    try {
      const { data } = (await mine(await login(ctx, 'nisha')).expect(200)).body;
      expect(data.salon.id).toBe('s1');
      expect(data.points).toMatchObject({ month, total: 45, sources: [{ label: 'Hygiene', points: 40 }, { label: 'Deep clean', points: 5 }], star: { needed: 100, progress: 45, stars: 0 } });
      expect(data.points.latest).toHaveLength(3);
      expect(data.report.filed.submittedAt).toBeTruthy();
      expect(data.deepCleans.map((clean: { id: string }) => clean.id)).toEqual(['d1']);
      const events = data.events.soon.map((event: { id: string }) => event.id);
      expect(events).toContain('q1');
      expect(events).not.toContain('q2');
      expect(data.contests.items.map((each: { id: string; place: number | null; canJoin: boolean }) => [each.id, each.place, each.canJoin])).toEqual([['k1', 1, false], ['k2', null, true]]);
      expect(data.leaves).toMatchObject({ daysOff: 1, waiting: 2 }); // l8 and l9 above
      expect(data.leaves.coming.map((leave: { id: string }) => leave.id)).toEqual(['l1', 'l8', 'l9']);
      expect(data.notices).toBeInstanceOf(Array);

      await ctx.db.query(`delete from role_menus where role = 'staff'`);
      const none = (await mine(await login(ctx, 'nisha')).expect(200)).body.data;
      expect(none).toMatchObject({ report: null, deepCleans: null, events: null, contests: null, leaves: null, notices: null });
    } finally {
      await ctx.db.query(`delete from role_menus where role = 'staff'`);
      await ctx.db.query(`insert into role_menus (role, menu) select 'staff', unnest($1::text[]) on conflict do nothing`, [before]);
    }
  });
});
