import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API, createTestContext, login, type TestContext } from './harness.js';

type People = { total: number; people: Array<{ id: string; points: number; awards: number; salonNames: string[] }>; salons: Array<{ id: string; points: number }> };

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
const people = async (cookie: string, month = '2026-11') => (await get(`/points/people?month=${month}`, cookie).expect(200)).body.data as People;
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

  it('lists the people of the reader\'s salons with what they earned there, most first', async () => {
    const salon = await people(anjali);
    expect(salon.people.slice(0, 2)).toMatchObject([{ id: 'st1', points: 15, awards: 2, salonNames: ['Edappally'] }, { id: 'm1', points: 10 }]);
    expect(salon.total).toBe(25);
    expect(salon.salons).toMatchObject([{ id: 's1', points: 25 }]);
    const cluster = await people(rahul);
    expect(cluster.people[0]).toMatchObject({ id: 'st1', points: 35 });
    expect(cluster.salons.slice(0, 2)).toMatchObject([{ id: 's1', points: 25 }, { id: 's2', points: 20 }]);
    const all = await people(admin);
    expect(all.total).toBe(45);
    expect(all.people.length).toBeGreaterThan(cluster.people.length);
    expect(all.people.some((person) => person.points === 0)).toBe(true);
    await get('/points/people', nisha).expect(403);
    await get('/points/people?month=2026-13', admin).expect(400);
  });

  it('opens one person\'s awards, at the reader\'s salons only', async () => {
    const seen = (await get('/points/people/st1?month=2026-11', anjali).expect(200)).body.data;
    expect(seen).toMatchObject({ month: '2026-11', total: 15, person: { id: 'st1', points: 15 } });
    expect(seen.awards.map((each: { earnedOn: string }) => each.earnedOn)).toEqual(['2026-11-30', '2026-11-01']);
    expect((await get('/points/people/st1?month=2026-11', fathima).expect(200)).body.data.total).toBe(20);
    expect((await get('/points/people/m1?month=2026-11', fathima).expect(403)).body.error.code).toBe('OUT_OF_SCOPE');
    await get('/points/people/st1', nisha).expect(403);
    expect((await get('/points/mine?month=2026-11', nisha).expect(200)).body.data.total).toBe(35);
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
