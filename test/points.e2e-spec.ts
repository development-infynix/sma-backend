import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, todayInKolkata } from '../src/common/dates.js';
import { PointsSweeper } from '../src/points/points.sweeper.js';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

type Insights = { total: number; previousTotal: number; earning: number; people: number; days: unknown[]; salons: unknown[]; sources: unknown[]; top: unknown[] };

let ctx: TestContext;
let admin: string;
let rahul: string; // cluster c1: s1, s2, s3
let anjali: string; // m1, manager of s1
let fathima: string; // manager of s2
let nisha: string; // st1, staff of s1

beforeAll(async () => {
  ctx = await createTestContext();
  [admin, rahul, anjali, fathima, nisha] = await Promise.all(
    (['admin', 'rahul', 'anjali', 'fathima', 'nisha'] as const).map((who) => login(ctx, who)),
  ) as [string, string, string, string, string];
});
afterAll(async () => {
  await ctx?.close();
});

const get = (path: string, cookie: string) => ctx.http().get(API + path).set('Cookie', cookie);
const insights = async (cookie: string, month = '2026-11') => (await get(`/points/insights?month=${month}`, cookie).expect(200)).body.data as Insights;
const award = (id: string, user: string, salon: string, points: number, date: string) =>
  ctx.db.query(
    `insert into point_awards (id, user_id, salon_id, source, source_id, label, points, earned_on) values ($1, $2, $3, 'checklist', $1, 'Hygiene', $4, $5)`,
    [id, user, salon, points, date],
  );

describe('the Rewards screen', () => {
  beforeEach(async () => {
    await ctx.db.query('delete from point_awards');
    await award('a1', 'st1', 's1', 10, '2026-11-01');
    await award('a2', 'st1', 's1', 5, '2026-11-30');
    await award('a3', 'st1', 's2', 20, '2026-11-12'); // the same person, earned at another salon
    await award('a4', 'm1', 's1', 10, '2026-11-01');
    await award('a5', 'st1', 's1', 99, '2026-12-01'); // another month
  });

  it('adds up the month at the reader\'s salons only', async () => {
    const salon = await insights(anjali);
    expect(salon).toMatchObject({
      total: 25,
      previousTotal: 0,
      earning: 2,
      days: [{ date: '2026-11-01', points: 20 }, { date: '2026-11-30', points: 5 }],
      salons: [{ id: 's1', points: 25 }],
      sources: [{ source: 'checklist', label: 'Hygiene', points: 25 }],
      top: [{ id: 'st1', points: 15 }, { id: 'm1', points: 10 }],
    });
    expect(salon.people).toBeGreaterThanOrEqual(2);
    const cluster = await insights(rahul);
    expect(cluster.top[0]).toMatchObject({ id: 'st1', points: 35 });
    expect(cluster.salons.slice(0, 2)).toMatchObject([{ id: 's1', points: 25 }, { id: 's2', points: 20 }]);
    const all = await insights(admin);
    expect(all.total).toBe(45);
    expect(all.people).toBeGreaterThan(cluster.people);
    await get('/points/insights', nisha).expect(403);
    await get('/points/insights?month=2026-13', admin).expect(400);
  });

  it('compares a finished month with the whole one before, a running one up to the same day', async () => {
    const now = (await ctx.db.query<{ day: string; month: string; last: string }>(
      `select to_char(d, 'YYYY-MM-DD') as day, to_char(d, 'YYYY-MM') as month, to_char(date_trunc('month', d) - interval '1 month', 'YYYY-MM') as last
       from (select now() at time zone 'Asia/Kolkata' as d) t`,
    )).rows[0]!;
    await ctx.db.query('delete from point_awards');
    await award('b1', 'st1', 's1', 7, `${now.last}-01`);
    await award('b2', 'st1', 's1', 11, `${now.last}-28`);
    expect((await insights(admin, now.month)).previousTotal).toBe(Number(now.day.slice(8)) >= 28 ? 18 : 7);
    await ctx.db.query('delete from point_awards');
    await award('b3', 'st1', 's1', 7, '2026-01-31');
    expect((await insights(admin, '2026-02')).previousTotal).toBe(7);
  });

  it('gives one person\'s history: every month or one, at the reader\'s salons only', async () => {
    const history = async (cookie: string, query = '', id = 'st1') => (await get(`/points/people/${id}${query}`, cookie).expect(200)).body.data as { total: number; hasMore: boolean; awards: Array<{ earnedOn: string }> };
    const seen = await history(anjali);
    expect(seen).toMatchObject({ total: 114, hasMore: false });
    expect(seen.awards.map((each) => each.earnedOn)).toEqual(['2026-12-01', '2026-11-30', '2026-11-01']);
    expect((await history(anjali, '?month=2026-11')).total).toBe(15);
    expect((await history(fathima)).total).toBe(20);
    expect((await history(admin)).total).toBe(134);
    expect((await get('/points/people/m1', fathima).expect(403)).body.error.code).toBe('OUT_OF_SCOPE');
    expect(await history(admin, '', 'c1')).toMatchObject({ total: 0, awards: [] }); // no points yet
    await get('/points/people/st1', nisha).expect(403);
    await get('/points/people/st1?page=0', admin).expect(400);
    expect((await get('/points/mine?month=2026-11', nisha).expect(200)).body.data.total).toBe(35);

    await ctx.db.query(
      `insert into point_awards (id, user_id, salon_id, source, source_id, label, points, earned_on)
       select 'p' || n, 'st1', 's1', 'checklist', 'p' || n, 'Hygiene', 1, '2026-10-01' from generate_series(1, 120) n`,
    );
    const [first, second] = [await history(admin), await history(admin, '?page=2')];
    expect([first.awards.length, first.hasMore, second.awards.length, second.hasMore]).toEqual([100, true, 24, false]);
    expect(second.total).toBe(254);
  });

  it('tells everyone who earns how, from the checklists as they are set now', async () => {
    const item = (await ctx.db.query<{ id: string; list_id: string }>("select i.id, i.list_id from list_items i join lists l on l.id = i.list_id and l.kind = 'day' order by l.sort, i.sort limit 1")).rows[0]!;
    await ctx.db.query('update list_items set points = null');
    await ctx.db.query('update list_items set points = 8 where id = $1', [item.id]);
    for (const cookie of [admin, rahul, anjali, nisha]) {
      const { checklists } = (await get('/points/rules', cookie).expect(200)).body.data;
      expect(checklists[0]).toMatchObject({ id: item.list_id, points: 8 });
      expect(checklists[0].items[0]).toMatchObject({ id: item.id, points: 8 });
      expect(checklists[1].points).toBeNull();
    }
    await ctx.db.query('update list_items set points = null');
  });
});

describe('saving one checklist whole', () => {
  type Item = { id?: string; text: string; points: number | null };
  type List = { id: string; name: string; points: number | null; items: Item[] };
  const lists = async () => (await get('/checklists', admin).expect(200)).body.data as List[];
  const save = (body: object, cookie = admin) => ctx.http().put(`${API}/checklists`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);

  it('saves its name, items, points, new and removed items together, and leaves the others alone', async () => {
    const [first, ...rest] = await lists() as [List, ...List[]];
    const [item, dropped, ...others] = first.items as [Item, Item, ...Item[]];
    const after = (await save({
      id: first.id,
      name: ' Renamed ',
      items: [{ ...item, text: 'Reworded', points: 12 }, ...others, { text: 'Brand new', points: 3 }].map(({ id, text, points }: Item) => ({ id, text, points })),
      removed: [dropped.id],
    }).expect(200)).body.data as List[];
    expect(after[0]).toMatchObject({ id: first.id, name: 'Renamed', points: 15 });
    expect(after[0]!.items.map((each) => each.text)).toEqual(['Reworded', ...others.map((each) => each.text), 'Brand new']);
    expect(after[0]!.items[0]!.id).toBe(item.id);
    expect(after.slice(1)).toEqual(rest);

    const made = (await save({ name: 'Retail', items: [{ text: 'Shelf faced', points: null }], removed: [] }).expect(200)).body.data as List[];
    expect(made.at(-1)).toMatchObject({ name: 'Retail', points: null, items: [{ text: 'Shelf faced' }] });
    expect(made).toHaveLength(after.length + 1);
  });

  it('refuses when its items changed meanwhile, or the input is wrong, and changes nothing', async () => {
    const before = await lists();
    const { id, name } = before[0]!;
    const items = before[0]!.items.map(({ id: itemId, text, points }) => ({ id: itemId, text, points }));
    // One left out without being named as removed: someone else added it.
    expect((await save({ id, name: 'X', items: items.slice(1), removed: [] }).expect(409)).body.error.code).toBe('CONFLICT');
    // Deleted by someone else, sent twice, or another list's.
    await save({ id, name, items: [...items, { id: 'ghost', text: 'a', points: null }], removed: [] }).expect(409);
    await save({ id, name, items: [...items, items[0]], removed: [] }).expect(409);
    await save({ name: 'X', items: [items[0]], removed: [] }).expect(409);
    // The closing list is not one of the day's.
    await save({ id: 'closing', name: 'X', items: [{ text: 'a', points: null }], removed: [] }).expect(404);
    await save({ id, name, items: [], removed: items.map((item) => item.id) }).expect(400);
    await save({ name: 'X', items: [{ text: 'a', points: 1001 }], removed: [] }).expect(400);
    await save({ name: 'X', items: [{ text: ' ', points: null }], removed: [] }).expect(400);
    await save({ id, name, items, removed: [] }, rahul).expect(403);
    expect(await lists()).toEqual(before);
  });
});

describe('applications', () => {
  const today = todayInKolkata();
  const month = `${today.slice(0, 7)}-01`;
  const put = (body: object, cookie = admin) => ctx.http().put(`${API}/points/applications`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
  const OFF = { on: false, points: null };
  const KEEP = { on: false, use: 'checklist', points: null };
  const APPROVAL_OFF = { ...OFF, rejection: KEEP };
  const approve = (cookie: string) => ctx.http().post(`${API}/records/s1/${today}/approve`).set('Origin', ORIGIN).set('Cookie', cookie).send({});
  const given = async (source: string) =>
    (await ctx.db.query<{ user_id: string; salon_id: string | null; points: number; day: string }>(
      `select user_id, salon_id, points, to_char(earned_on, 'YYYY-MM-DD') as day from point_awards where source = $1 order by user_id`, [source],
    )).rows;
  const sweep = () => ctx.app.get(PointsSweeper).sweep();
  const pay = (id: string, by: string, amount: number, salon = 's1', on = today) =>
    ctx.db.query(
      `insert into payments (id, salon_id, client_id, paid_on, method, service, product, recorded_by) values ($1, $2, 'pc', $3, 'cash', $4, 0, $5)`,
      [id, salon, on, amount, by],
    );

  beforeEach(async () => {
    for (const table of ['point_awards', 'records', 'payments', 'sales_role_targets', 'sales_targets']) await ctx.db.query(`delete from ${table}`);
    await ctx.db.query("delete from settings where key like 'points_%' or key like 'checklist_%'");
    await ctx.db.query("insert into clients (id, name, phone, source) values ('pc', 'Client', '9800000000', 'manual') on conflict do nothing");
  });

  const submitted = () =>
    ctx.db.query("insert into records (id, salon_id, date, status, submitted_at, submitted_by) values ('r1', 's1', $1, 'submitted', now(), 'm1')", [today]);

  it('admin switches them and sets points; everyone who earns reads them', async () => {
    expect((await get('/points/rules', nisha).expect(200)).body.data.applications).toEqual({ approval: APPROVAL_OFF, target: OFF, deepClean: { ...OFF, custom: false }, contests: OFF });
    const on = { approval: { on: true, points: 5, rejection: KEEP }, target: { on: false, points: 200 }, deepClean: { on: true, points: 30, custom: true }, contests: { on: true, points: 40 } };
    expect((await put(on).expect(200)).body.data).toEqual(on);
    expect((await get('/points/rules', nisha).expect(200)).body.data.applications).toEqual(on);
    await put({ approval: { on: true, points: null, rejection: KEEP }, target: OFF }).expect(400); // on needs points
    await put({ approval: { on: true, points: 10_001, rejection: KEEP }, target: OFF }).expect(400);
    await put({ approval: APPROVAL_OFF }).expect(400);
    await put({ ...on, deepClean: { on: true, points: null, custom: false } }).expect(400);
    await put({ ...on, deepClean: { on: true, points: null, custom: true } }).expect(400); // an event may still use the default
    // An older page does not send the deep clean rule: it stays.
    expect((await put({ approval: on.approval, target: on.target }).expect(200)).body.data).toEqual(on);
    await put(on, rahul).expect(403);
  });

  it('gives the cluster manager who approved a day its points at the final approval', async () => {
    await put({ approval: { on: true, points: 5, rejection: KEEP }, target: OFF }).expect(200);
    await submitted();
    await approve(rahul).expect(200);
    expect(await given('approval')).toEqual([]); // admin is still to approve
    await approve(admin).expect(200);
    expect(await given('approval')).toEqual([{ user_id: 'c1', salon_id: 's1', points: 5, day: today }]);
  });

  it('gives nothing for an approval while it is off', async () => {
    await submitted();
    await approve(rahul).expect(200);
    await approve(admin).expect(200);
    expect(await given('approval')).toEqual([]);
  });

  it('gives the cluster manager points for a day they reject: the day\'s own, or custom ones', async () => {
    const reject = (cookie: string) => ctx.http().post(`${API}/records/s1/${today}/reject`).set('Origin', ORIGIN).set('Cookie', cookie).send({ note: 'Not done' });
    const rule = (rejection: object, on = true) => put({ approval: { on, points: 5, rejection }, target: OFF });
    const item = (id: string, points: number | null) =>
      ctx.db.query("insert into record_items (record_id, item_id, list_id, list_name, list_sort, text, sort, points) values ('r1', $1, 'l', 'L', 1, 'x', 1, $2)", [id, points]);
    const again = async (...points: Array<number | null>) => {
      await ctx.db.query('delete from point_awards');
      await ctx.db.query('delete from records');
      await submitted();
      for (const [index, each] of points.entries()) await item(`i${index}`, each);
    };
    const earned = [{ user_id: 'c1', salon_id: 's1', points: 12, day: today }];

    await rule({ on: true, use: 'custom', points: null }).expect(400); // custom needs points
    await rule({ on: true, use: 'other', points: 1 }).expect(400);

    await rule({ on: true, use: 'checklist', points: null }).expect(200);
    await again(10, 2, null);
    await reject(rahul).expect(200);
    expect(await given('rejection')).toEqual(earned);
    expect(await given('checklist')).toEqual([]);
    expect(await given('approval')).toEqual([]);

    await again(null); // the day was worth nothing
    await reject(rahul).expect(200);
    expect(await given('rejection')).toEqual([]);

    await rule({ on: true, use: 'custom', points: 12 }).expect(200);
    await again(3);
    await reject(rahul).expect(200);
    expect(await given('rejection')).toEqual(earned);

    await again(3); // admin rejects after the cluster manager approved: nothing for either
    await approve(rahul).expect(200);
    await reject(admin).expect(200);
    expect([...(await given('rejection')), ...(await given('approval'))]).toEqual([]);

    await rule({ on: true, use: 'custom', points: 12 }, false).expect(200); // the approval is off, so this is too
    await again(3);
    await reject(rahul).expect(200);
    expect(await given('rejection')).toEqual([]);
  });

  it('switching admin approval off finishes the days waiting for admin, with their points', async () => {
    const config = (adminApproval: boolean) =>
      ctx.http().put(`${API}/checklists/config`).set('Origin', ORIGIN).set('Cookie', admin).send({ submitBy: null, approveBy: null, exemptDays: [], adminApproval }).expect(200);
    await put({ approval: { on: true, points: 5, rejection: KEEP }, target: OFF }).expect(200);
    await submitted();
    // Two more: one admin rejected after the cluster manager approved, one nobody approved yet.
    await ctx.db.query(
      `insert into records (id, salon_id, date, status, submitted_at, submitted_by)
       values ('r2', 's1', $1::date - 1, 'submitted', now(), 'm1'), ('r3', 's1', $1::date - 2, 'submitted', now(), 'm1')`, [today]);
    await ctx.db.query(
      `insert into record_items (record_id, item_id, list_id, list_name, list_sort, text, sort, points)
       select id, 'i', 'l', 'L', 1, 'x', 1, 10 from records`);
    await ctx.db.query("insert into record_approvals (record_id, level, approved_by) values ('r2', 'cluster', 'c1')");
    await ctx.db.query("insert into record_rejections (record_id, level, rejected_by, note) values ('r2', 'admin', 'u_admin', 'No')");
    await approve(rahul).expect(200);
    expect(await given('checklist')).toEqual([]);

    await config(false);
    const people = (await given('checklist')).map((each) => [each.user_id, each.points, each.day]);
    expect(people).toContainEqual(['m1', 10, today]);
    expect(people).toContainEqual(['st1', 10, today]);
    expect(people.every((each) => each[2] === today)).toBe(true); // r1 only
    expect(await given('approval')).toEqual([{ user_id: 'c1', salon_id: 's1', points: 5, day: today }]);
    expect((await ctx.db.query("select record_id from record_approvals where final")).rows).toEqual([{ record_id: 'r1' }]);

    await config(false); // saved again, and back on: nothing twice, nothing taken
    await config(true);
    expect(await given('checklist')).toHaveLength(people.length);
    expect(await given('approval')).toHaveLength(1);
  });

  it('tells what waits for approval, with whom, and what was missed', async () => {
    const yesterday = addDays(today, -1);
    const read = () => insights(admin, today.slice(0, 7));
    const add = async (id: string, salon: string, date: string, status: string, points: number | null) => {
      await ctx.db.query("insert into records (id, salon_id, date, status, submitted_at, submitted_by) values ($1, $2, $3, $4, case when $4 = 'submitted' then now() end, case when $4 = 'submitted' then 'm1' end)", [id, salon, date, status]);
      await ctx.db.query("insert into record_items (record_id, item_id, list_id, list_name, list_sort, text, sort, points) values ($1, 'i', 'l', 'L', 1, 'x', 1, $2)", [id, points]);
    };
    const team = (await read()).salons.find((salon) => salon.id === 's1')!.people;
    expect(team).toBeGreaterThan(1);
    const none = { rejected: 0, unfinished: 0, expired: 0 };
    await add('r1', 's1', today, 'submitted', 10);
    await add('r2', 's2', today, 'submitted', null); // gives no points: in neither
    expect(await read()).toMatchObject({ waiting: { points: 10 * team, cluster: 1, admin: 0 }, missed: { points: 0, ...none } });
    await approve(rahul).expect(200);
    expect((await read()).waiting).toEqual({ points: 10 * team, cluster: 0, admin: 1 });
    await approve(admin).expect(200);
    expect(await read()).toMatchObject({ total: 10 * team, waiting: { points: 0, cluster: 0, admin: 0 } });

    await ctx.db.query('delete from records');
    await add('r3', 's1', today, 'open', 10); // still running: not missed yet
    expect((await read()).missed).toEqual({ points: 0, ...none });
    await ctx.db.query("update records set status = 'submitted', submitted_at = now(), submitted_by = 'm1' where id = 'r3'");
    await ctx.db.query("insert into record_rejections (record_id, level, rejected_by, note) values ('r3', 'cluster', 'c1', 'No')");
    expect((await read()).missed).toEqual({ points: 10 * team, ...none, rejected: 1 });
    await ctx.db.query('delete from record_rejections');
    await ctx.db.query("insert into settings (key, value) values ('checklist_approve_by', '00:00')");
    expect(await read()).toMatchObject({ waiting: { points: 0 }, missed: { points: 10 * team, ...none, expired: 1 } });

    // Yesterday's, in its own month.
    await ctx.db.query('delete from records');
    await add('r4', 's1', yesterday, 'open', 10);
    expect((await insights(admin, yesterday.slice(0, 7))).missed).toEqual({ points: 10 * team, ...none, unfinished: 1 });
  });

  it('gives staff, managers and cluster managers points for reaching their own target, and takes them back when it no longer holds', async () => {
    const target = (salon: string, role: string, amount: number) =>
      ctx.db.query('insert into sales_role_targets (salon_id, month, role, service) values ($1, $2, $3, $4)', [salon, month, role, amount]);
    await target('s1', 'staff', 100);
    await target('s1', 'manager', 300);
    await ctx.db.query(`insert into sales_targets (salon_id, month, service) values ('s1', $1, 400), ('s2', $1, 100)`, [month]);
    await pay('p1', 'st1', 60);
    await put({ approval: APPROVAL_OFF, target: { on: true, points: 50 } }).expect(200);
    expect(await given('target')).toEqual([]);

    await pay('p2', 'st1', 40);
    expect(await sweep()).toBe(true);
    expect(await given('target')).toEqual([{ user_id: 'st1', salon_id: 's1', points: 50, day: today }]);

    await pay('p3', 'm1', 300);
    await pay('p4', 'm2', 100, 's2'); // no target of their own; it counts for the cluster
    await sweep();
    await sweep(); // once only
    expect(await given('target')).toEqual([
      { user_id: 'c1', salon_id: null, points: 50, day: today },
      { user_id: 'm1', salon_id: 's1', points: 50, day: today },
      { user_id: 'st1', salon_id: 's1', points: 50, day: today },
    ]);
    // The cluster manager's has no salon: admin and they see it, their salon managers do not.
    expect((await insights(admin, today.slice(0, 7))).total).toBe(150);
    expect((await insights(rahul, today.slice(0, 7))).total).toBe(150);
    expect((await insights(anjali, today.slice(0, 7))).total).toBe(100);

    await ctx.db.query(`update payments set status = 'cancelled', cancelled_at = now() where id = 'p2'`);
    await sweep();
    expect((await given('target')).map((each) => each.user_id)).toEqual(['m1']);

    // Someone deactivated keeps what they reached.
    await ctx.db.query("update users set active = false where id = 'm1'");
    await sweep();
    expect((await given('target')).map((each) => each.user_id)).toEqual(['m1']);
    await ctx.db.query("update users set active = true where id = 'm1'");

    // Off: given points stay, no new ones.
    await put({ approval: APPROVAL_OFF, target: { on: false, points: 50 } }).expect(200);
    await pay('p5', 'st1', 500);
    await sweep();
    expect((await given('target')).map((each) => each.user_id)).toEqual(['m1']);
  });

  it('never reaches back before the month it was switched on, and dates last month\'s on its last day', async () => {
    const [last] = (await ctx.db.query<{ first: string; end: string }>(
      `select to_char($1::date - interval '1 month', 'YYYY-MM-DD') as first, to_char($1::date - interval '1 day', 'YYYY-MM-DD') as end`, [month],
    )).rows;
    await ctx.db.query(`insert into sales_role_targets (salon_id, month, role, service) values ('s1', $1, 'staff', 100)`, [last!.first]);
    await pay('p1', 'st1', 100, 's1', last!.end);
    await put({ approval: APPROVAL_OFF, target: { on: true, points: 50 } }).expect(200);
    expect(await given('target')).toEqual([]);
    // On since last month: a payment dated back still counts.
    await ctx.db.query(`update settings set value = jsonb_set(value::jsonb, '{since}', to_jsonb($1::text))::text where key = 'points_target_completion'`, [last!.first.slice(0, 7)]);
    await sweep();
    expect(await given('target')).toEqual([{ user_id: 'st1', salon_id: 's1', points: 50, day: last!.end }]);
  });
});

describe('points to stars', () => {
  type Person = { id: string; progress: number; stars: number; recent: Array<{ number: number; points: number; earnedOn: string }> };
  const today = todayInKolkata();
  const HIKE_OFF = { on: false, stars: null };
  const put = (body: object, cookie = admin) => ctx.http().put(`${API}/points/stars`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
  const people = async (cookie = admin) => (await get('/points/stars', cookie).expect(200)).body.data.people as Person[];
  const nishas = async () => (await people()).find((person) => person.id === 'st1')!;
  const sweep = () => ctx.app.get(PointsSweeper).sweep();

  beforeEach(async () => {
    for (const table of ['point_stars', 'point_awards']) await ctx.db.query(`delete from ${table}`);
    await ctx.db.query("delete from settings where key like 'points_%'");
  });

  it('admin sets the points for a star and the hike', async () => {
    expect((await get('/points/stars', nisha).expect(200)).body.data.rule).toEqual({ points: null, hike: HIKE_OFF });
    const rule = { points: 100, hike: { on: true, stars: 10 } };
    expect((await put(rule).expect(200)).body.data.rule).toEqual(rule);
    expect((await get('/points/rules', nisha).expect(200)).body.data.stars).toEqual(rule);
    await put({ points: 0, hike: HIKE_OFF }).expect(400);
    await put({ points: 100, hike: { on: true, stars: null } }).expect(400);
    await put({ points: 100 }).expect(400);
    await put(rule, rahul).expect(403);
  });

  it('turns points into stars once, and a new rule leaves the earned ones alone', async () => {
    await award('a1', 'st1', 's1', 250, '2026-11-01');
    expect(await nishas()).toMatchObject({ progress: 250, stars: 0, recent: [] });
    await put({ points: 100, hike: HIKE_OFF }).expect(200);
    const two = [{ number: 2, points: 100, earnedOn: today }, { number: 1, points: 100, earnedOn: today }];
    expect(await nishas()).toMatchObject({ progress: 50, stars: 2, recent: two });

    await Promise.all([sweep(), put({ points: 400, hike: HIKE_OFF })]); // dearer: the two stay, as does the way so far
    expect(await nishas()).toMatchObject({ progress: 50, stars: 2, recent: two });
    await award('a2', 'st1', 's1', 350, '2026-12-01');
    expect(await sweep()).toBe(true);
    await sweep();
    expect(await nishas()).toMatchObject({ progress: 0, stars: 3, recent: [{ number: 3, points: 400, earnedOn: today }, ...two] });

    await ctx.db.query("delete from point_awards where id = 'a2'"); // points taken back: the stars stay
    await sweep();
    expect(await nishas()).toMatchObject({ progress: 0, stars: 3 });
    await award('a3', 'st1', 's1', 360, '2026-12-02'); // 350 owed first
    await sweep();
    expect(await nishas()).toMatchObject({ progress: 10, stars: 3 });

    await put({ points: null, hike: HIKE_OFF }).expect(200);
    await award('a4', 'st1', 's1', 5000, '2026-12-03');
    await sweep();
    expect(await nishas()).toMatchObject({ progress: 5010, stars: 3 });
  });

  it('shows people only as far as the reader reaches', async () => {
    const ids = async (cookie: string) => (await people(cookie)).map((person) => person.id);
    expect(await ids(nisha)).toEqual(['st1']);
    const salon = await ids(anjali);
    expect(salon).toEqual(expect.arrayContaining(['m1', 'st1']));
    expect(salon).not.toContain('m2');
    expect(salon).not.toContain('c1');
    const cluster = await ids(rahul);
    expect(cluster).toEqual(expect.arrayContaining(['c1', 'm1', 'm2', 'st1']));
    expect(cluster).not.toContain('c2');
    const all = await ids(admin);
    expect(all).toEqual(expect.arrayContaining(['c1', 'c2', 'm1', 'm2', 'st1']));
    expect(all).not.toContain('u_admin');
    expect(all).not.toContain('h1');
  });

  it('searches by name or salon, within what the reader reaches', async () => {
    const find = async (q: string, cookie = admin) =>
      (await get(`/points/stars?q=${encodeURIComponent(q)}`, cookie).expect(200)).body.data.people as Array<{ id: string; name: string; salonName: string | null }>;
    const everyone = await find('');
    const nishaRow = everyone.find((person) => person.id === 'st1')!;
    expect((await find(` ${nishaRow.name.slice(0, 4).toUpperCase()} `)).map((person) => person.id)).toContain('st1');
    const salon = await find(nishaRow.salonName!);
    expect(salon.map((person) => person.id)).toEqual(expect.arrayContaining(['m1', 'st1']));
    expect(salon.length).toBeLessThan(everyone.length);
    for (const nobody of ['%', '_', 'zzzz']) expect(await find(nobody)).toEqual([]);
    const other = everyone.find((person) => person.id === 'm2')!;
    expect((await find(other.name)).map((person) => person.id)).toContain('m2');
    expect((await find(other.name, anjali)).map((person) => person.id)).not.toContain('m2');
    await get(`/points/stars?q=${'x'.repeat(101)}`, admin).expect(400);
  });
});
