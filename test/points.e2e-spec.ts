import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
