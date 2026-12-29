import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, nowInKolkata, todayInKolkata } from '../src/common/dates.js';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

let ctx: TestContext;
let admin: string;
let rahul: string; // cluster c1: s1, s2, s3
let anjali: string; // m1, manager of s1
let fathima: string; // m2, manager of s2
let meera: string; // m4, manager of s4 (cluster c2)
let nisha: string; // st1, staff of s1
const today = todayInKolkata();
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

beforeAll(async () => {
  ctx = await createTestContext();
  [admin, rahul, anjali, fathima, meera, nisha] = await Promise.all(
    (['admin', 'rahul', 'anjali', 'fathima', 'meera', 'nisha'] as const).map((who) => login(ctx, who)),
  ) as [string, string, string, string, string, string];
  await ctx.db.query(
    "insert into role_menus (role, menu) select role, 'contests' from unnest(array['cluster', 'manager', 'staff']) role on conflict do nothing",
  );
});
afterAll(async () => {
  await ctx?.close();
});
beforeEach(async () => {
  await ctx.db.query('delete from contests');
  await ctx.db.query('delete from point_awards');
  await ctx.db.query("delete from settings where key like 'contests_%' or key = 'points_contests'");
});

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const send = (method: Method, path: string, cookie: string, body?: object) => {
  const req = ctx.http()[method](API + path).set('Origin', ORIGIN).set('Cookie', cookie);
  return body ? req.send(body) : req;
};
const BASE = {
  title: 'Keratin push', kind: 'service', tasks: [{ title: 'Keratin treatment', targetQty: 70 }] as Array<{ id?: string; title: string; targetQty: number }>,
  startDate: addDays(today, -20), endDate: addDays(today, 10), startTime: '00:00', endTime: '23:59', joinBy: addDays(today, 1), joinTime: '23:59', points: 50, description: '', salonIds: [] as string[],
};
const create = (cookie: string, changes: object = {}) => send('post', '/contests', cookie, { ...BASE, ...changes });
/** Each contest's task ids, in order, as made. */
const tasksOf = new Map<string, string[]>();
const make = async (changes: object = {}, cookie = admin) => {
  const { id, tasks } = (await create(cookie, changes).expect(201)).body.data as { id: string; tasks: Array<{ id: string }> };
  tasksOf.set(id, tasks.map((task) => task.id));
  return id;
};
const TWO = [{ title: 'Argan shampoo', targetQty: 70 }, { title: 'Hair serum', targetQty: 80 }];
const join = (id: string, cookie: string) => send('post', `/contests/${id}/join`, cookie);
/** One Nisha has joined. */
const joined = async (changes: object = {}) => {
  const id = await make(changes);
  await join(id, nisha).expect(200);
  return id;
};
const read = async (id: string, cookie = admin) => (await send('get', `/contests/${id}`, cookie).expect(200)).body.data;
const work = (id: string, cookie: string, { task = 0, note = 'B-104' } = {}, file: Buffer | null = PNG, name = 'bill.png') => {
  const req = ctx.http().post(`${API}/contests/${id}/tasks/${tasksOf.get(id)![task]}/entries`).set('Origin', ORIGIN).set('Cookie', cookie).field('note', note);
  return file ? req.attach('file', file, name) : req;
};
/** Sends it in, and gives its id. */
const sent = async (id: string, cookie: string, task = 0) => {
  await join(id, cookie).expect(200);
  const before = new Set(((await read(id, cookie)).entries as Array<{ id: string }>).map((entry) => entry.id));
  const after = (await work(id, cookie, { task }).expect(201)).body.data.entries as Array<{ id: string }>;
  return after.find((entry) => !before.has(entry.id))!.id;
};
const finish = (id: string, cookie: string) => send('post', `/contests/${id}/submit`, cookie);
/** Every task done, and the contest sent in. */
const handIn = async (id: string, cookie: string) => {
  await join(id, cookie).expect(200);
  for (const [task, { mine }] of ((await read(id, cookie)).tasks as Array<{ mine: string | null }>).entries()) {
    if (mine !== 'pending') await work(id, cookie, { task }).expect(201);
  }
  return (await finish(id, cookie).expect(200)).body.data;
};
const decide = (id: string, user: string, cookie: string, body: object = { decision: 'verified' }) =>
  send('patch', `/contests/${id}/participants/${user}/decision`, cookie, body);
const refuse = (id: string, tasks: number[], reason = 'The bill is not clear') => ({ decision: 'rejected', reason, taskIds: tasks.map((task) => tasksOf.get(id)![task]!) });
type Person = { userId: string; progress: object; earned: number | null; reason: string | null; canCheck: boolean };
const person = async (id: string, user: string, cookie = admin) => ((await read(id, cookie)).participants as Person[]).find((each) => each.userId === user)!;
const settings = (changes: object, cookie = admin) =>
  send('put', '/contests/settings', cookie, { clusterHost: false, managersHost: false, proofRequired: true, ...changes });
const awards = async (id: string) =>
  (
    await ctx.db.query<{ user_id: string; source_key: string; points: number; day: string; label: string }>(
      `select user_id, source_key, points, earned_on::text as day, label from point_awards where source = 'contest' and source_id = $1 order by source_key, user_id`,
      [id],
    )
  ).rows;
const code = (response: { body: { error: { code: string } } }) => response.body.error.code;

describe('running a contest', () => {
  it('admin for every salon or some, a cluster manager only for theirs', async () => {
    await settings({ clusterHost: true }).expect(200);
    const everywhere = await make();
    expect(await read(everywhere, meera)).toMatchObject({ salonIds: [], status: 'live', points: 50, canManage: false });
    await create(rahul).expect(400); // must choose salons
    await create(rahul, { salonIds: ['s4'] }).expect(403);
    const own = await make({ salonIds: ['s1'] }, rahul);
    expect(await read(own, rahul)).toMatchObject({ createdBy: 'Rahul Menon', canManage: true, salonNames: ['Edappally'] });
    expect(code(await send('get', `/contests/${own}`, fathima).expect(403))).toBe('OUT_OF_SCOPE');
    for (const who of [anjali, nisha]) await create(who, { salonIds: ['s1'] }).expect(403);
    await send('patch', `/contests/${everywhere}`, rahul, { ...BASE, salonIds: ['s1'] }).expect(403);
    await send('post', `/contests/${everywhere}/end`, rahul).expect(403);
    await send('delete', `/contests/${everywhere}`, rahul).expect(403);
  });

  it('refuses dates and tasks that make no sense', async () => {
    await create(admin, { endDate: addDays(today, -1) }).expect(400);
    await create(admin, { startDate: addDays(today, 5), endDate: addDays(today, 4) }).expect(400);
    await create(admin, { startDate: '2026-02-31' }).expect(400);
    await create(admin, { startDate: today, endDate: today, joinBy: today }).expect(201); // one day is fine
    for (const joinBy of [addDays(today, -1), addDays(today, 11), '', undefined]) await create(admin, { joinBy }).expect(400);
    const task = BASE.tasks[0]!;
    for (const tasks of [[], undefined, [{ ...task, targetQty: 0 }], [{ ...task, title: ' ' }], [task, { title: 'x' }]]) await create(admin, { tasks }).expect(400);
    for (const bad of [{ kind: 'other' }, { title: ' ' }, { points: -1 }]) await create(admin, bad).expect(400);
  });

  it('starts and ends at its times, India time', async () => {
    const at = (minutes: number) => {
      const when = new Date(Date.now() + minutes * 60_000);
      return { day: todayInKolkata(when), time: nowInKolkata(when) };
    };
    const [before, soon, later] = [at(-10), at(10), at(20)];
    await create(admin, { startDate: soon.day, startTime: soon.time, endDate: soon.day, endTime: soon.time, joinBy: soon.day }).expect(400);
    await create(admin, { endDate: before.day, endTime: before.time, joinBy: before.day }).expect(400); // already over
    const runs = { startDate: before.day, startTime: before.time, endDate: later.day, endTime: later.time };
    await create(admin, { ...runs, joinBy: later.day, joinTime: at(21).time }).expect(400); // after it ends
    await create(admin, { ...runs, joinBy: before.day, joinTime: before.time }).expect(400); // already closed
    const closing = await make({ ...runs, joinBy: soon.day, joinTime: soon.time });
    expect(await read(closing, nisha)).toMatchObject({ canJoin: true, joinBy: soon.day, joinTime: soon.time });
    await ctx.db.query('update contests set join_by = $2, join_time = $3 where id = $1', [closing, before.day, before.time]);
    expect((await read(closing, nisha)).canJoin).toBe(false);
    expect(code(await join(closing, nisha).expect(409))).toBe('RECORD_LOCKED');
    await send('delete', `/contests/${closing}`, admin).expect(200);
    for (const startTime of ['24:00', '9:00', undefined]) await create(admin, { startTime }).expect(400);
    const coming = await joined({ startDate: soon.day, startTime: soon.time, endDate: later.day, endTime: later.time, joinBy: later.day, joinTime: later.time });
    expect(await read(coming)).toMatchObject({ status: 'upcoming', startTime: soon.time, endTime: later.time });
    await work(coming, nisha).expect(409);
    const id = await joined({ startDate: before.day, startTime: before.time, endDate: soon.day, endTime: soon.time, joinBy: soon.day, joinTime: soon.time });
    await work(id, nisha).expect(201);
    await ctx.db.query("update contests set start_date = start_date - 1, end_date = $2, end_time = $3, join_by = $2, join_time = $3 where id = $1", [id, before.day, before.time]);
    expect((await read(id)).status).toBe('finished');
    const list = async (view: string) => (await send('get', `/contests?view=${view}`, nisha).expect(200)).body.data.items.map((each: { id: string }) => each.id);
    expect(await list('live')).toEqual([coming]);
    expect(await list('ended')).toEqual([id]);
  });

  it('lists live and coming ones; those over or ended under ended, and all of them under all', async () => {
    const live = await make();
    const coming = await make({ title: 'Later', startDate: addDays(today, 2) });
    await handIn(live, nisha);
    const list = async (view: string) => (await send('get', `/contests?view=${view}`, nisha).expect(200)).body.data.items as Array<{ id: string; status: string }>;
    expect((await list('live')).map((each) => [each.id, each.status])).toEqual([[live, 'live'], [coming, 'upcoming']]);
    expect((await send('post', `/contests/${live}/end`, admin).expect(200)).body.data.status).toBe('ended');
    await send('post', `/contests/${live}/end`, admin).expect(409);
    expect((await list('live')).map((each) => each.id)).toEqual([coming]);
    expect((await list('all')).map((each) => each.id)).toEqual([coming, live]);
    expect((await list('ended')).map((each) => [each.id, each.status])).toEqual([[live, 'ended']]);
    const over = await make({ title: 'Over' });
    await ctx.db.query('update contests set end_date = $2, join_by = $2 where id = $1', [over, addDays(today, -1)]);
    expect((await list('ended')).map((each) => each.status).sort()).toEqual(['ended', 'finished']);
    await send('get', '/contests?view=other', nisha).expect(400);
    expect((await read(live, nisha)).entries).toMatchObject([{ status: 'pending' }]);
    await send('patch', `/contests/${live}`, admin, BASE).expect(409);
    expect(code(await work(live, nisha).expect(409))).toBe('RECORD_LOCKED');
    await decide(live, 'st1', rahul).expect(200); // still checked after it ended
  });

  it('keeps the work done fitting when it is edited; a new task is to do for those waiting too', async () => {
    const id = await make({ tasks: TWO });
    const [shampoo, serum] = tasksOf.get(id)!;
    await sent(id, nisha);
    const edit = (changes: object) => send('patch', `/contests/${id}`, admin, { ...BASE, tasks: [{ ...TWO[0]!, id: shampoo }], ...changes });
    await edit({ startDate: addDays(today, 1) }).expect(409);
    await edit({ kind: 'product' }).expect(409);
    await edit({ salonIds: ['s2'] }).expect(409);
    expect((await edit({ tasks: [{ ...TWO[1]!, id: serum }] }).expect(409)).body.error.message).toContain('Argan shampoo');
    await edit({ tasks: [{ ...TWO[0]!, id: 'another' }] }).expect(409);
    const renamed = [{ id: serum, title: 'Serum', targetQty: 60 }, { ...TWO[0]!, id: shampoo }, { title: 'Comb', targetQty: 5 }];
    const saved = (await edit({ title: 'Renamed', salonIds: ['s1'], tasks: renamed }).expect(200)).body.data;
    expect(saved).toMatchObject({ title: 'Renamed', salonIds: ['s1'], tasks: [{ id: serum, title: 'Serum', targetQty: 60 }, { id: shampoo }, { title: 'Comb' }] });
    await edit({}).expect(200); // the tasks without work go
    expect((await read(id)).tasks).toHaveLength(1);
    expect(await awards(id)).toEqual([]); // not sent in
    await finish(id, nisha).expect(200);
    const more = (await edit({ tasks: [{ ...TWO[0]!, id: shampoo }, { title: 'Comb', targetQty: 5 }] }).expect(200)).body.data;
    expect(more.waiting).toBe(0);
    await decide(id, 'st1', rahul).expect(409);
    expect(await read(id, nisha)).toMatchObject({ mine: { total: 2, count: 1, state: null }, submit: { open: true } });
  });

  it('given points later, it pays those already verified', async () => {
    const id = await make({ points: 0 });
    await handIn(id, nisha);
    await decide(id, 'st1', rahul).expect(200);
    expect(await awards(id)).toEqual([]);
    await send('patch', `/contests/${id}`, admin, { ...BASE, tasks: [{ ...BASE.tasks[0]!, id: tasksOf.get(id)![0]! }] }).expect(200);
    expect(await awards(id)).toMatchObject([{ user_id: 'st1', points: 50 }]);
  });
});

describe('participating', () => {
  const people = (contest: { participants: Array<{ userId: string }> }) => contest.participants.map((person) => person.userId);
  const take = (method: 'post' | 'delete', id: string, user: string, cookie = admin) => send(method, `/contests/${id}/participants/${user}`, cookie);

  it('nobody is in until they join; then everyone sees them and their progress, not their proof', async () => {
    const id = await make({ kind: 'product' });
    expect(await read(id, nisha)).toMatchObject({ participants: [], joined: 0, me: null, canJoin: true, mine: null, submit: { open: false } });
    expect(code(await work(id, nisha).expect(409))).toBe('CONFLICT');
    const mine = (await join(id, nisha).expect(200)).body.data;
    expect(mine).toMatchObject({ joined: 1, me: 'joined', canJoin: false, canLeave: true, mine: { count: 0 }, submit: { open: true } });
    await join(id, nisha).expect(200); // twice is fine
    await join(id, meera).expect(200);
    await sent(id, nisha);
    const other = await read(id, anjali); // not in it herself
    expect(people(other).sort()).toEqual(['m4', 'st1']);
    expect(other.participants.find((person: { userId: string }) => person.userId === 'st1').progress).toMatchObject({ total: 1, count: 1 });
    expect(other).toMatchObject({ entries: [], removed: [], me: null });
    const listed = (await send('get', '/contests', anjali).expect(200)).body.data.items;
    expect(listed[0]).toMatchObject({ joined: 2, canJoin: true });
  });

  it('only those it is for, until participation closes, while it is not over', async () => {
    const service = await make();
    for (const who of [admin, rahul, anjali]) await join(service, who).expect(403);
    expect((await read(service, anjali)).canJoin).toBe(false);
    await join(await make({ salonIds: ['s2'] }), nisha).expect(403);
    await join(await make({ startDate: addDays(today, 2) }), nisha).expect(200); // before it starts
    await ctx.db.query('update contests set join_by = $2 where id = $1', [service, addDays(today, -1)]);
    expect((await read(service, nisha)).canJoin).toBe(false);
    expect(code(await join(service, nisha).expect(409))).toBe('RECORD_LOCKED');
    const over = await make();
    await send('post', `/contests/${over}/end`, admin).expect(200);
    await join(over, nisha).expect(409);
  });

  it('leaving is possible until work is sent in', async () => {
    const id = await joined();
    expect((await send('delete', `/contests/${id}/join`, nisha).expect(200)).body.data).toMatchObject({ me: null, joined: 0, canJoin: true });
    await send('delete', `/contests/${id}/join`, nisha).expect(409);
    await sent(id, nisha);
    expect((await read(id, nisha)).canLeave).toBe(false);
    await send('delete', `/contests/${id}/join`, nisha).expect(409);
  });

  it('the host removes someone: their work stops counting, and only the host brings them back', async () => {
    const id = await make();
    await handIn(id, nisha);
    for (const who of [rahul, anjali, nisha]) await take('delete', id, 'st1', who).expect(403);
    const without = (await take('delete', id, 'st1').expect(200)).body.data;
    expect(without).toMatchObject({ participants: [], removed: [{ userId: 'st1' }], entries: [], joined: 0, waiting: 0 });
    await take('delete', id, 'st1').expect(404);
    expect(await read(id, nisha)).toMatchObject({ me: 'removed', canJoin: false, mine: null, entries: [], removed: [] });
    await join(id, nisha).expect(403);
    await work(id, nisha).expect(403);
    await finish(id, nisha).expect(403);
    await decide(id, 'st1', rahul).expect(404);
    expect((await send('post', `/contests/${id}/verify-all`, rahul).expect(200)).body.data).toEqual({ changed: 0 });
    const back = (await take('post', id, 'st1').expect(200)).body.data;
    expect(back).toMatchObject({ participants: [{ userId: 'st1', progress: { count: 1 } }], removed: [], waiting: 1 });
    await take('post', id, 'st1').expect(404);
    await decide(id, 'st1', rahul).expect(200);
    expect(await awards(id)).toHaveLength(1);
  });

  it('once someone joined, its kind and their salon stay', async () => {
    const id = await joined();
    const edit = (changes: object) => send('patch', `/contests/${id}`, admin, { ...BASE, tasks: [{ ...BASE.tasks[0]!, id: tasksOf.get(id)![0]! }], ...changes });
    await edit({ kind: 'product' }).expect(409);
    await edit({ salonIds: ['s2'] }).expect(409);
    await edit({ salonIds: ['s1'], joinBy: addDays(today, 3) }).expect(200);
    await take('delete', id, 'st1').expect(200);
    await edit({ salonIds: ['s2'] }).expect(200);
    await take('post', id, 'st1').expect(409); // it no longer runs at their salon
  });
});

describe('on hold', () => {
  it('stops everything participants do, until it is resumed; what was sent in is still checked', async () => {
    const id = await make({ kind: 'product', tasks: TWO });
    const entry = await sent(id, nisha);
    await join(id, anjali).expect(200);
    await handIn(id, fathima);
    const edit = (changes: object) =>
      send('patch', `/contests/${id}`, admin, { ...BASE, kind: 'product', tasks: TWO.map((task, index) => ({ ...task, id: tasksOf.get(id)![index]! })), ...changes });
    expect((await edit({ onHold: true }).expect(200)).body.data.status).toBe('on_hold');
    expect(await read(id, nisha)).toMatchObject({ status: 'on_hold', submit: { open: false }, entries: [{ canDelete: false }] });
    expect(await read(id, anjali)).toMatchObject({ canLeave: false });
    for (const refused of [
      work(id, nisha, { task: 1 }), send('delete', `/contests/entries/${entry}`, nisha), send('delete', `/contests/${id}/join`, anjali), join(id, meera), finish(id, nisha),
    ]) expect((await refused.expect(409)).body.error.message).toBe('The host has put this contest on hold.');
    const live = (await send('get', '/contests?view=live', nisha).expect(200)).body.data.items as Array<{ status: string }>;
    expect(live.map((each) => each.status)).toEqual(['on_hold']);
    await decide(id, 'm2', rahul).expect(200);
    expect((await edit({}).expect(200)).body.data.status).toBe('live');
    await work(id, nisha, { task: 1 }).expect(201);
    await edit({ onHold: true }).expect(200);
    await send('post', `/contests/${id}/end`, admin).expect(200); // can be ended while it waits
  });
});

describe('a product image for each task', () => {
  const upload = (id: string, cookie: string, task = 0, file = PNG) =>
    ctx.http().post(`${API}/contests/${id}/tasks/${tasksOf.get(id)![task]}/image`).set('Origin', ORIGIN).set('Cookie', cookie).attach('file', file, 'shampoo.png');
  const withIds = (id: string) => TWO.map((task, index) => ({ ...task, id: tasksOf.get(id)![index]! }));

  it('whoever manages the contest adds, replaces and removes it; everyone sees it', async () => {
    const id = await make({ kind: 'product', tasks: TWO });
    expect((await read(id)).tasks).toMatchObject([{ title: 'Argan shampoo', targetQty: 70, image: null }, { title: 'Hair serum', image: null }]);
    for (const who of [rahul, anjali, nisha]) await upload(id, who).expect(403);
    expect(code(await upload(id, admin, 0, Buffer.from('not a photo')).expect(415))).toBe('INVALID_IMAGE');
    const first = (await upload(id, admin, 1).expect(201)).body.data.tasks;
    expect(first).toMatchObject([{ image: null }, { image: { name: 'shampoo.png', url: expect.stringContaining('/api/v1/files') } }]);
    expect((await upload(id, admin, 1).expect(201)).body.data.tasks[1].image.url).not.toBe(first[1].image.url);
    const listed = (await send('get', '/contests', nisha).expect(200)).body.data.items as Array<{ tasks: Array<{ image: object | null }> }>;
    expect(listed[0]!.tasks[1]!.image).toMatchObject({ name: 'shampoo.png' });
    // An ordinary edit keeps it.
    const edited = await send('patch', `/contests/${id}`, admin, { ...BASE, kind: 'product', tasks: withIds(id) }).expect(200);
    expect(edited.body.data.tasks[1].image).not.toBeNull();
    const gone = await send('delete', `/contests/${id}/tasks/${tasksOf.get(id)![1]}/image`, admin).expect(200);
    expect(gone.body.data.tasks[1].image).toBeNull();
    await send('delete', `/contests/${id}/tasks/other/image`, admin).expect(404);
  });

  it('a service has none, and changing to service drops them', async () => {
    await upload(await make(), admin).expect(400);
    const id = await make({ kind: 'product', tasks: TWO });
    await upload(id, admin).expect(201);
    const edited = await send('patch', `/contests/${id}`, admin, { ...BASE, tasks: withIds(id) }).expect(200);
    expect(edited.body.data.tasks[0].image).toBeNull();
  });
});

describe('hosting', () => {
  const canCreate = async (who: string) => (await send('get', '/contests', who).expect(200)).body.data.canCreate as boolean;

  it('cluster and salon managers only once admin allows them, each on their own', async () => {
    expect((await send('get', '/contests/settings', admin).expect(200)).body.data).toEqual({
      clusterHost: false, managersHost: false, clusterCheck: true, staffJoin: true, managersJoin: true, proofRequired: true,
    });
    for (const who of [rahul, anjali, nisha]) {
      await send('get', '/contests/settings', who).expect(403);
      await settings({}, who).expect(403);
      await create(who, { salonIds: ['s1'] }).expect(403);
      expect(await canCreate(who)).toBe(false);
    }
    expect(await canCreate(admin)).toBe(true);
    await settings({ clusterHost: true }).expect(200);
    expect([await canCreate(rahul), await canCreate(anjali)]).toEqual([true, false]);
    await create(rahul, { salonIds: ['s1'] }).expect(201);
    await create(anjali, { salonIds: ['s1'] }).expect(403);
    const log = await ctx.db.query("select details from settings_log where action = 'contest_settings_changed' order by id desc limit 1");
    expect(log.rows[0].details).toEqual([{ field: 'clusterHost', from: 'off', to: 'on' }]);
    await settings({ managersHost: true }).expect(200);
    expect([await canCreate(rahul), await canCreate(anjali)]).toEqual([false, true]);
    await create(nisha, { salonIds: ['s1'] }).expect(403); // staff never
  });

  it('cluster managers only view once admin takes the checking from them', async () => {
    const id = await make({ salonIds: ['s1'] });
    await sent(id, nisha);
    await finish(id, nisha).expect(200);
    expect(await person(id, 'st1', rahul)).toMatchObject({ canCheck: true });
    await settings({ clusterCheck: false }).expect(200);
    expect(await read(id, rahul)).toMatchObject({ canCheck: false, waiting: 1 });
    expect(await person(id, 'st1', rahul)).toMatchObject({ canCheck: false });
    await decide(id, 'st1', rahul).expect(403);
    await send('post', `/contests/${id}/verify-all`, rahul).expect(403);
    expect(await person(id, 'st1')).toMatchObject({ canCheck: true });
    await decide(id, 'st1', admin).expect(200);
  });

  it('a salon manager hosts for their salon alone, sees everyone in it, and does not check the work', async () => {
    await settings({ managersHost: true }).expect(200);
    await create(anjali).expect(400); // must choose a salon
    await create(anjali, { salonIds: ['s2'] }).expect(403);
    const id = await make({ salonIds: ['s1'] }, anjali);
    const entry = await sent(id, nisha);
    const seen = await read(id, anjali);
    expect(seen).toMatchObject({ canManage: true, mine: null, submit: { open: false }, entries: [{ id: entry, canDelete: false }] });
    expect(seen.participants.map((person: { userId: string }) => person.userId)).toContain('st1');
    await finish(id, nisha).expect(200);
    expect(await person(id, 'st1', anjali)).toMatchObject({ progress: { count: 1, state: 'sent' }, canCheck: false });
    await decide(id, 'st1', anjali).expect(403);
    const other = await make();
    expect((await read(other, anjali)).participants).toEqual([]);
    await send('post', `/contests/${other}/end`, anjali).expect(403);
    // Switched off, what they host stays theirs to manage.
    await settings({}).expect(200);
    await send('patch', `/contests/${id}`, anjali, { ...BASE, title: 'Ours', salonIds: ['s1'], tasks: [{ ...BASE.tasks[0]!, id: tasksOf.get(id)![0]! }] }).expect(200);
    await send('post', `/contests/${id}/end`, anjali).expect(200);
    await send('delete', `/contests/${id}`, anjali).expect(200);
  });
});

describe('sending in work', () => {
  it('staff in both kinds, the salon manager only in a product contest, each their own', async () => {
    const service = await joined();
    const product = await joined({ kind: 'product' });
    await join(product, anjali).expect(200);
    expect((await work(service, nisha).expect(201)).body.data).toMatchObject({
      mine: { total: 1, count: 1, state: null }, tasks: [{ mine: 'pending' }], entries: [{ userName: expect.any(String), taskTitle: 'Keratin treatment', note: 'B-104', date: today }],
    });
    expect(code(await work(service, anjali).expect(403))).toBe('ROLE_NOT_ELIGIBLE');
    expect((await read(service, anjali)).mine).toBeNull();
    const own = (await work(product, anjali).expect(201)).body.data;
    expect(own.participants.map((person: { userId: string }) => person.userId).sort()).toEqual(['m1', 'st1']);
    expect(own.entries[0].files[0]).toMatchObject({ url: expect.stringContaining('/api/v1/files'), name: 'bill.png', image: true });
    for (const who of [admin, rahul]) await work(product, who).expect(403);
    // Nobody in the same salon sees the other's.
    expect((await read(product, nisha)).entries).toEqual([]);
  });

  it('only while it runs, and each task once', async () => {
    const id = await joined({ tasks: TWO });
    const both = await Promise.all([work(id, nisha), work(id, nisha)]); // at the same time
    expect(both.map((each) => each.status).sort()).toEqual([201, 409]);
    expect(code(await work(id, nisha).expect(409))).toBe('CONFLICT');
    expect((await read(id, nisha))).toMatchObject({ mine: { total: 2, count: 1 }, tasks: [{ mine: 'pending' }, { mine: null }], waiting: 0 });
    await work(id, nisha, { task: 1, note: 'x'.repeat(201) }).expect(400);
    const coming = await joined({ startDate: addDays(today, 1) });
    expect(code(await work(coming, nisha).expect(409))).toBe('RECORD_LOCKED');
    const elsewhere = await make({ salonIds: ['s2'] });
    expect(code(await work(elsewhere, nisha).expect(403))).toBe('OUT_OF_SCOPE');
    tasksOf.set(coming, ['other']);
    tasksOf.set(id, ['other']);
    await work(id, nisha).expect(404);
  });

  it('who may join is a setting; those already in go on', async () => {
    const service = await make();
    const product = await joined({ kind: 'product' });
    expect([(await read(service)).contestants, (await read(product)).contestants]).toEqual([['staff'], ['staff', 'manager']]);
    await settings({ managersJoin: false }).expect(200);
    expect(await read(product, anjali)).toMatchObject({ contestants: ['staff'], canJoin: false });
    expect((await join(product, anjali).expect(403)).body.error.message).toBe('Admin has not allowed salon managers to participate in contests.');
    await settings({}).expect(200); // left out: as saved
    expect((await read(product, anjali)).canJoin).toBe(false);
    await settings({ managersJoin: true, staffJoin: false }).expect(200);
    await join(product, anjali).expect(200);
    await join(service, anjali).expect(403); // a service contest never takes managers
    await join(service, nisha).expect(403);
    expect((await read(service, nisha)).contestants).toEqual([]);
    await work(product, nisha).expect(201);
  });

  it('takes images, PDF and Excel as proof, needed while the settings say so; the note never is', async () => {
    const id = await joined();
    expect(code(await work(id, nisha, {}, null).expect(400))).toBe('PROOF_REQUIRED');
    for (const [file, name] of [['not a photo', 'a.png'], ['<html></html>', 'a.html'], ['plain', 'a.txt']] as const) {
      expect(code(await work(id, nisha, {}, Buffer.from(file), name).expect(415))).toBe('INVALID_IMAGE');
    }
    expect(code(await work(id, nisha, {}, Buffer.concat([PNG, Buffer.alloc(4 * 1024 * 1024)])).expect(413))).toBe('FILE_TOO_LARGE');
    const half = Buffer.concat([PNG, Buffer.alloc(2.5 * 1024 * 1024)]);
    expect(code(await work(id, nisha, {}, half).attach('file', half, 'c.png').expect(413))).toBe('FILE_TOO_LARGE'); // 4 MB in all
    await work(id, nisha).attach('file', PNG, 'b.png').attach('file', PNG, 'c.png').attach('file', PNG, 'd.png').expect(400); // at most 3
    const sheet = Buffer.concat([Buffer.from('PK'), Buffer.from('xl/workbook.xml')]);
    const done = await work(id, nisha, { note: '' }, Buffer.from('%PDF-1.7 bill'), 'bill.pdf').attach('file', sheet, 'sales.xlsx').expect(201);
    expect(done.body.data.entries[0]).toMatchObject({ note: '', files: [{ name: 'bill.pdf', image: false }, { name: 'sales.xlsx', image: false }] });
    await settings({ proofRequired: false }).expect(200);
    await work(await joined(), nisha, {}, null).expect(201);
  });

  it('can be taken back until the contest is sent in; admin also removes a rejected one, nobody a verified one', async () => {
    const id = await make();
    const drop = (entry: string, cookie: string) => send('delete', `/contests/entries/${entry}`, cookie);
    await drop(await sent(id, nisha), nisha).expect(200);
    const entry = await sent(id, nisha);
    await drop(entry, rahul).expect(403);
    await finish(id, nisha).expect(200);
    for (const who of [nisha, admin]) await drop(entry, who).expect(409);
    await decide(id, 'st1', rahul, refuse(id, [0])).expect(200);
    await drop(entry, nisha).expect(409);
    await drop(entry, admin).expect(200);
    await handIn(id, nisha);
    await decide(id, 'st1', rahul).expect(200);
    const [verified] = (await read(id)).entries as Array<{ id: string; status: string; canDelete: boolean }>;
    expect(verified).toMatchObject({ status: 'verified', canDelete: false });
    for (const who of [nisha, admin]) await drop(verified!.id, who).expect(409);
  });
});

describe('checking and points', () => {
  it('tasks only move the progress; the whole contest is sent in once all are done, and verified gives the points once', async () => {
    const id = await make({ kind: 'product', tasks: TWO });
    await sent(id, anjali);
    await sent(id, nisha);
    expect(await person(id, 'st1', rahul)).toMatchObject({ progress: { total: 2, count: 1, state: null }, canCheck: false });
    expect((await read(id, rahul)).waiting).toBe(0);
    expect((await finish(id, nisha).expect(409)).body.error.message).toBe('Complete every task first: 1 to go.');
    await decide(id, 'st1', rahul).expect(409); // not sent in
    await work(id, nisha, { task: 1 }).expect(201);
    expect((await finish(id, nisha).expect(200)).body.data).toMatchObject({ mine: { count: 2, state: 'sent' }, waiting: 1, submit: { open: false } });
    await finish(id, nisha).expect(409);
    expect(await read(id, rahul)).toMatchObject({ waiting: 1 });
    expect((await person(id, 'st1', rahul)).canCheck).toBe(true);
    for (const who of [anjali, nisha]) await decide(id, 'st1', who).expect(403);
    expect(await awards(id)).toEqual([]);
    const done = (await decide(id, 'st1', rahul).expect(200)).body.data;
    expect(await awards(id)).toEqual([{ user_id: 'st1', source_key: 'all', points: 50, day: today, label: 'Keratin push' }]);
    expect((done.participants as Person[]).find((each) => each.userId === 'st1')).toMatchObject({ progress: { count: 2, state: 'verified' }, earned: 50 });
    await decide(id, 'st1', rahul).expect(409);
    await finish(id, nisha).expect(409);
    // A task added later takes nothing back. Deleting the contest keeps the points too.
    const tasks = [...TWO.map((task, index) => ({ ...task, id: tasksOf.get(id)![index]! })), { title: 'Comb', targetQty: 5 }];
    await send('patch', `/contests/${id}`, admin, { ...BASE, kind: 'product', tasks }).expect(200);
    expect((await person(id, 'st1')).progress).toMatchObject({ state: 'verified' });
    await send('delete', `/contests/${id}`, admin).expect(200);
    expect(await awards(id)).toHaveLength(1);
  });

  it('rejected with a reason and the tasks at fault: only those are done again', async () => {
    const id = await make({ kind: 'product', tasks: TWO });
    await handIn(id, nisha);
    await join(id, anjali).expect(200);
    for (const body of [{ decision: 'rejected' }, refuse(id, [1], ' '), refuse(id, []), { ...refuse(id, [1]), reason: 'x'.repeat(501) }]) {
      await decide(id, 'st1', rahul, body).expect(400);
    }
    await decide(id, 'st1', rahul, { ...refuse(id, [1]), taskIds: ['other'] }).expect(404);
    await decide(id, 'st1', rahul, refuse(id, [1])).expect(200);
    expect(await read(id, nisha)).toMatchObject({ mine: { count: 1, state: 'rejected' }, tasks: [{ mine: 'pending' }, { mine: 'rejected' }], waiting: 0, submit: { open: true } });
    expect(await person(id, 'st1', nisha)).toMatchObject({ reason: 'The bill is not clear', decidedBy: 'Rahul Menon' });
    expect((await person(id, 'st1', anjali)).reason).toBeNull(); // not for the others
    await finish(id, nisha).expect(409);
    await work(id, nisha).expect(409); // that one was fine
    await work(id, nisha, { task: 1 }).expect(201);
    await finish(id, nisha).expect(200);
    expect((await person(id, 'st1', rahul)).reason).toBe('The bill is not clear'); // to compare with
    await decide(id, 'st1', rahul).expect(200);
    expect(await awards(id)).toHaveLength(1);
  });

  it('the leaderboard: most tasks first, then whoever got there first; staff see it once they join', async () => {
    const id = await make({ kind: 'product', tasks: TWO });
    const order = async (cookie: string) => ((await read(id, cookie)).participants as Person[]).map((each) => each.userId);
    await sent(id, anjali);
    await join(id, meera).expect(200);
    await handIn(id, fathima);
    expect(await read(id, nisha)).toMatchObject({ board: false, participants: [], joined: 3 });
    for (const who of [admin, rahul, anjali]) expect(await order(who)).toEqual(['m2', 'm1', 'm4']);
    await sent(id, nisha);
    expect(await read(id, nisha)).toMatchObject({ board: true });
    expect(await order(nisha)).toEqual(['m2', 'm1', 'st1', 'm4']); // as many as Anjali, but later
    await work(id, nisha, { task: 1 }).expect(201);
    expect(await order(nisha)).toEqual(['m2', 'st1', 'm1', 'm4']);
    const listed = (await send('get', '/contests', anjali).expect(200)).body.data.items;
    expect(listed[0].participants).toBeUndefined();
  });

  it('two checks at the same time: one counts', async () => {
    const id = await make();
    await handIn(id, nisha);
    const both = await Promise.all([decide(id, 'st1', rahul), decide(id, 'st1', admin, refuse(id, [0]))]);
    expect(both.map((each) => each.status).sort()).toEqual([200, 409]);
  });

  it('verify all takes only those sent in at the caller\'s salons', async () => {
    const id = await make({ kind: 'product', tasks: TWO });
    await sent(id, nisha); // not sent in
    for (const who of [anjali, fathima, meera]) await handIn(id, who);
    await send('post', `/contests/${id}/verify-all`, anjali).expect(403);
    expect((await send('post', `/contests/${id}/verify-all`, rahul).expect(200)).body.data).toEqual({ changed: 2 });
    expect((await awards(id)).map((each) => each.user_id)).toEqual(['m1', 'm2']);
    expect((await person(id, 'm4', rahul)).canCheck).toBe(false);
    expect(code(await decide(id, 'm4', rahul).expect(403))).toBe('OUT_OF_SCOPE');
    expect((await send('post', `/contests/${id}/verify-all`, admin).expect(200)).body.data).toEqual({ changed: 1 });
    expect((await person(id, 'st1')).progress).toMatchObject({ count: 1, state: null });
  });

  it('uses the default points unless it has its own; 0 and switched off give none', async () => {
    const rule = (on: boolean, points: number | null) =>
      ctx.db.query(
        `insert into settings (key, value) values ('points_contests', $1) on conflict (key) do update set value = excluded.value`,
        [JSON.stringify({ on, points, since: on ? today.slice(0, 7) : null })],
      );
    const reach = async (points: number | null) => {
      const id = await make({ points });
      await handIn(id, nisha);
      await decide(id, 'st1', rahul).expect(200);
      return { shown: (await read(id)).points, given: (await awards(id)).map((each) => each.points) };
    };
    await rule(false, 30);
    expect(await reach(null)).toEqual({ shown: null, given: [] });
    expect(await reach(70)).toEqual({ shown: 70, given: [70] });
    await rule(true, 30);
    expect(await reach(null)).toEqual({ shown: 30, given: [30] });
    expect(await reach(0)).toEqual({ shown: null, given: [] });
  }, 90_000);

  it('needs the Contests menu', async () => {
    await ctx.db.query("delete from role_menus where role = 'staff' and menu = 'contests'");
    try {
      await send('get', '/contests', nisha).expect(403);
    } finally {
      await ctx.db.query("insert into role_menus (role, menu) values ('staff', 'contests')");
    }
  });
});
