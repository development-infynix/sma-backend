import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, todayInKolkata } from '../src/common/dates.js';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

let ctx: TestContext;
let admin: string;
let rahul: string; // cluster c1: s1, s2, s3
let anjali: string; // m1, manager of s1
let fathima: string; // manager of s2
let nisha: string; // st1, staff of s1
const today = todayInKolkata();
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

beforeAll(async () => {
  ctx = await createTestContext();
  [admin, rahul, anjali, fathima, nisha] = await Promise.all(
    (['admin', 'rahul', 'anjali', 'fathima', 'nisha'] as const).map((who) => login(ctx, who)),
  ) as [string, string, string, string, string];
});
afterAll(async () => {
  await ctx?.close();
});

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const send = (method: Method, path: string, cookie: string, body?: object) => {
  const req = ctx.http()[method](API + path).set('Origin', ORIGIN).set('Cookie', cookie);
  return body ? req.send(body) : req;
};
const rule = (on: boolean, points: number | null, custom = true) =>
  ctx.db.query(
    `insert into settings (key, value) values ('points_deep_clean', $1) on conflict (key) do update set value = excluded.value`,
    [JSON.stringify({ on, points, custom, since: null })],
  );
const readSettings = async (cookie = admin) => (await send('get', '/deepclean/settings', cookie).expect(200)).body.data;
const saveSettings = (changes: object, cookie = admin) => {
  const request = ctx.http().put(`${API}/deepclean/settings`).set('Origin', ORIGIN).set('Cookie', cookie);
  return request.send({ adminApproval: true, photosRequired: true, ...changes });
};
const ITEMS = ['Floor scrubbed', 'Basins descaled', 'Vents cleaned'];
const create = (cookie: string, body: object = {}) =>
  send('post', '/deepclean', cookie, { salonIds: ['s1'], date: today, points: null, items: ITEMS, ...body });
const make = async (body: object = {}) => ((await create(admin, body).expect(201)).body.data as Array<{ id: string }>)[0]!.id;
const read = async (id: string, cookie = admin) => (await send('get', `/deepclean/${id}`, cookie).expect(200)).body.data;
const photo = (id: string, side: string, cookie = anjali, buffer = PNG, pair: number | string = 1) =>
  ctx.http().post(`${API}/deepclean/${id}/photos/${pair}/${side}`).set('Origin', ORIGIN).set('Cookie', cookie).attach('file', buffer, 'floor.png');
const tickAll = async (id: string) => {
  const items = ((await read(id)).items as Array<{ id: string }>).map((item) => ({ id: item.id, checked: true }));
  return send('patch', `/deepclean/${id}/items`, anjali, { items }).expect(200);
};
const submit = (id: string, cookie = anjali) => send('post', `/deepclean/${id}/submit`, cookie, { notes: 'Drain is loose' });
const finish = async (id: string) => {
  await tickAll(id);
  await photo(id, 'before').expect(201);
  await photo(id, 'after').expect(201);
  return (await submit(id).expect(200)).body.data;
};
const approve = (id: string, cookie: string) => send('post', `/deepclean/${id}/approve`, cookie);
const redo = (id: string, cookie: string, note: string) => send('post', `/deepclean/${id}/redo`, cookie, { note });
const awards = async (id: string) =>
  (await ctx.db.query<{ user_id: string; points: number; earned_on: string }>(
    `select user_id, points, earned_on::text from point_awards where source = 'deepclean' and source_id = $1 order by user_id`,
    [id],
  )).rows;

beforeEach(async () => {
  await ctx.db.query("delete from point_awards where source = 'deepclean'");
  await ctx.db.query('delete from deep_cleans');
  await ctx.db.query("delete from settings where key in ('checklist_admin_approval', 'deepclean_admin_approval', 'deepclean_cluster_approval', 'deepclean_photos_required')");
  await ctx.db.query(
    "insert into role_menus (role, menu) values ('cluster', 'deepclean'), ('manager', 'deepclean'), ('staff', 'deepclean') on conflict do nothing",
  );
  await rule(true, 40);
});

describe('creating', () => {
  it('admin and a cluster manager with the menu create; managers and staff never', async () => {
    const made = (await create(rahul, { salonIds: ['s1', 's2'], points: 75 }).expect(201)).body.data;
    expect(made).toHaveLength(2);
    expect(made[0]).toMatchObject({ salonId: 's1', status: 'due', points: 75, done: 0, total: 3, canDelete: true });
    await create(admin, { salonIds: ['s4'] }).expect(201);
    const tomorrow = addDays(today, 1);
    expect((await create(rahul, { salonIds: ['s4'], date: tomorrow }).expect(403)).body.error.code).toBe('OUT_OF_SCOPE');
    await create(anjali, { date: tomorrow }).expect(403);
    await create(nisha, { date: tomorrow }).expect(403);
    await ctx.db.query("delete from role_menus where role = 'cluster' and menu = 'deepclean'");
    await create(rahul, { date: tomorrow }).expect(403);
    await send('get', '/deepclean', rahul).expect(403);
  });

  it('is one a salon a day, all or none, from today', async () => {
    await make();
    const res = await create(admin, { salonIds: ['s1', 's2'] }).expect(409);
    expect(res.body.error.message).toBe('Edappally already has a deep clean on that date.');
    expect((await send('get', '/deepclean', admin).expect(200)).body.data.items).toHaveLength(1);
    await create(admin, { date: addDays(today, -1) }).expect(400);
    await create(admin, { date: '2027-02-31' }).expect(400);
    await create(admin, { salonIds: [] }).expect(400);
  });

  it('has its own items to tick, in order', async () => {
    const one = await make({ items: [' Store room ', 'Change bulbs'] });
    const other = await make({ salonIds: ['s2'] });
    const texts = async (id: string) => ((await read(id)).items as Array<{ text: string }>).map((item) => item.text);
    expect(await texts(one)).toEqual(['Store room', 'Change bulbs']);
    expect(await texts(other)).toEqual(ITEMS);
    for (const items of [[], [' '], Array.from({ length: 51 }, () => 'x'), undefined]) await create(admin, { salonIds: ['s3'], items }).expect(400);
  });

  it('uses the default points, or its own only while custom is on', async () => {
    const id = await make();
    expect((await read(id)).points).toBe(40);
    await rule(true, 60, false);
    expect((await read(id)).points).toBe(60);
    await create(admin, { salonIds: ['s2'], points: 5 }).expect(400);
    await rule(true, null);
    expect((await create(admin, { salonIds: ['s2'] }).expect(400)).body.error.message).toContain('No default points');
    await create(admin, { salonIds: ['s2'], points: 5 }).expect(201);
    await rule(false, 60);
    await create(admin, { salonIds: ['s3'] }).expect(201);
    await create(admin, { salonIds: ['s4'], points: 5 }).expect(400);
  });

  it('is deleted by admin or its creator, until submitted', async () => {
    const id = await make();
    await send('delete', `/deepclean/${id}`, rahul).expect(403);
    await send('delete', `/deepclean/${id}`, anjali).expect(403);
    await finish(id);
    expect((await send('delete', `/deepclean/${id}`, admin).expect(409)).body.error.code).toBe('RECORD_LOCKED');
    const other = await make({ salonIds: ['s2'] });
    await send('delete', `/deepclean/${other}`, admin).expect(200);
    await send('get', `/deepclean/${other}`, admin).expect(404);
  });
});

describe('settings', () => {
  it('are only admin\'s', async () => {
    expect(await readSettings()).toEqual({ adminApproval: true, clusterApproval: true, photosRequired: true });
    for (const who of [rahul, anjali, nisha]) {
      await send('get', '/deepclean/settings', who).expect(403);
      await saveSettings({}, who).expect(403);
    }
    await saveSettings({ photosRequired: 'no' }).expect(400);
    expect((await saveSettings({ photosRequired: false }).expect(200)).body.data).toEqual({ adminApproval: true, clusterApproval: true, photosRequired: false });
  });

  it('photos optional: ticking everything is enough', async () => {
    const id = await make();
    expect((await read(id)).photosRequired).toBe(true);
    await saveSettings({ photosRequired: false }).expect(200);
    expect((await submit(id).expect(409)).body.error.details).toEqual({ missing: 3 });
    await tickAll(id);
    expect((await submit(id).expect(200)).body.data).toMatchObject({ status: 'submitted', photos: [], photosRequired: false });
  });
});

describe('the salon manager', () => {
  it('needs every tick and both photos, then it is locked', async () => {
    const id = await make();
    expect((await submit(id).expect(409)).body.error).toMatchObject({
      code: 'DC_INCOMPLETE',
      details: { missing: 3 },
    });
    await tickAll(id);
    expect((await submit(id).expect(409)).body.error.message).toBe('Add a before and an after photo.');
    await photo(id, 'before').expect(201);
    expect((await submit(id).expect(409)).body.error.message).toBe('Each pair needs both its before and its after photo.');
    await photo(id, 'after', anjali, Buffer.from('hello')).expect(415);
    await photo(id, 'side').expect(400);
    await photo(id, 'after').expect(201);
    const sent = (await submit(id).expect(200)).body.data;
    expect(sent).toMatchObject({ status: 'submitted', waitingFor: 'cluster', notes: 'Drain is loose', late: false });
    expect(sent.photos).toHaveLength(1);
    expect(sent.photos[0].before.url).toContain('/api/v1/files');
    await submit(id).expect(409);
    await photo(id, 'after').expect(409);
    await send('patch', `/deepclean/${id}/items`, anjali, { items: [{ id: sent.items[0].id, checked: false }] }).expect(409);
  });

  it('takes more before and after pairs, each whole', async () => {
    const id = await make();
    await tickAll(id);
    for (const pair of [1, 2, 5]) {
      await photo(id, 'before', anjali, PNG, pair).expect(201);
      await photo(id, 'after', anjali, PNG, pair).expect(201);
    }
    const half = (await photo(id, 'after', anjali, PNG, 6).expect(201)).body.data;
    expect(half.photos.map((each: { pair: number }) => each.pair)).toEqual([1, 2, 5, 6]);
    expect(half.photos[3].before).toBeNull();
    await submit(id).expect(409);
    await send('delete', `/deepclean/${id}/photos/6`, rahul).expect(403);
    await send('delete', `/deepclean/${id}/photos/6`, fathima).expect(403);
    expect((await send('delete', `/deepclean/${id}/photos/6`, anjali).expect(200)).body.data).toMatchObject({ photosNeeded: null });
    for (const pair of [0, -1, 'x']) await photo(id, 'before', anjali, PNG, pair).expect(400);
    await ctx.db.query(
      `insert into deep_clean_photos (deep_clean_id, pair, side, key, name) select $1, n, side, 'k', 'n' from generate_series(10, 26) n, unnest(array['before', 'after']) side`,
      [id],
    );
    expect((await photo(id, 'before', anjali, PNG, 30).expect(400)).body.error.message).toBe('Add at most 20 before and after pairs.');
    await photo(id, 'before', anjali, PNG, 2).expect(201); // replaces
    await submit(id).expect(200);
    await send('delete', `/deepclean/${id}/photos/2`, anjali).expect(409);
  });

  it('only their own salon, only from its date; staff read', async () => {
    const id = await make();
    await send('get', `/deepclean/${id}`, fathima).expect(403);
    await photo(id, 'before', fathima).expect(403);
    await read(id, nisha);
    await photo(id, 'before', nisha).expect(403);
    await submit(id, admin).expect(403);
    const later = await make({ date: addDays(today, 3) });
    expect((await read(later)).status).toBe('upcoming');
    expect((await photo(later, 'before').expect(409)).body.error.message).toBe('It opens on its date.');
  });

  it('may finish late, and it says so', async () => {
    const id = await make();
    await ctx.db.query('update deep_cleans set date = $2 where id = $1', [id, addDays(today, -2)]);
    expect((await read(id)).status).toBe('overdue');
    expect(await finish(id)).toMatchObject({ status: 'submitted', late: true });
  });
});

describe('approval and points', () => {
  it('the cluster manager, then admin, whose approval gives the points once', async () => {
    const id = await make({ points: 75 });
    await approve(id, rahul).expect(409);
    await finish(id);
    await approve(id, admin).expect(403);
    await approve(id, anjali).expect(403);
    expect((await approve(id, rahul).expect(200)).body.data).toMatchObject({
      status: 'submitted',
      waitingFor: 'admin',
      clusterApprovedBy: 'Rahul Menon',
    });
    await approve(id, rahul).expect(409);
    expect(await awards(id)).toEqual([]);
    expect((await approve(id, admin).expect(200)).body.data).toMatchObject({ status: 'approved', points: 75 });
    const given = await awards(id);
    expect(given.map((row) => row.user_id)).toEqual(expect.arrayContaining(['m1', 'st1']));
    expect(given.every((row) => row.points === 75 && row.earned_on === today)).toBe(true);
    await approve(id, admin).expect(409);
    await redo(id, admin, 'Again').expect(409);
    expect((await send('get', '/deepclean', admin).expect(200)).body.data.items).toEqual([]);
    expect((await send('get', '/deepclean?view=done', anjali).expect(200)).body.data).toMatchObject({ items: [{ id }], hasMore: false });
    const later = await make({ date: addDays(today, 1) });
    const all = (await send('get', '/deepclean?view=all', anjali).expect(200)).body.data;
    expect(all.items.map((item: { id: string; status: string }) => [item.id, item.status])).toEqual([[later, 'upcoming'], [id, 'approved']]);
    await send('get', '/deepclean?view=other', anjali).expect(400);
  });

  it('gives the default as it is at the approval, and nothing while off', async () => {
    const id = await make();
    await finish(id);
    await approve(id, rahul).expect(200);
    await rule(true, 55);
    await approve(id, admin).expect(200);
    expect((await awards(id))[0]!.points).toBe(55);
    await rule(true, 99);
    expect((await read(id)).points).toBe(55); // what was given

    await ctx.db.query('delete from deep_cleans');
    const none = await make({ points: 10 });
    await finish(none);
    await rule(false, 99);
    await approve(none, rahul).expect(200);
    expect((await approve(none, admin).expect(200)).body.data.points).toBeNull();
    expect(await awards(none)).toEqual([]);
  });

  it('a redo needs a note, a new after photo, and both approvals again; the photos stay', async () => {
    const id = await make();
    await finish(id);
    await approve(id, rahul).expect(200);
    await redo(id, admin, '  ').expect(400);
    const back = (await redo(id, admin, 'Vents are dusty').expect(200)).body.data;
    expect(back).toMatchObject({ status: 'redo', redoNote: 'Vents are dusty', done: 3, clusterApprovedAt: null });
    expect(back.photosNeeded).toContain('new after photo');
    expect(back.photos[0].after).not.toBeNull();
    await submit(id).expect(409);
    await photo(id, 'after').expect(201);
    expect((await submit(id).expect(200)).body.data.waitingFor).toBe('cluster');
  });

  it('admin alone when the cluster manager does not have the menu', async () => {
    const id = await make();
    await finish(id);
    await ctx.db.query("delete from role_menus where role = 'cluster' and menu = 'deepclean'");
    expect(await read(id)).toMatchObject({ waitingFor: 'admin', needsCluster: false });
    await approve(id, rahul).expect(403);
    await approve(id, admin).expect(200);
    expect((await awards(id)).length).toBeGreaterThan(1);
  });

  it('cluster manager approval off: they only view, and admin approves alone', async () => {
    await saveSettings({ adminApproval: false, clusterApproval: false }).expect(400);
    const id = await make();
    await finish(id);
    await saveSettings({ clusterApproval: false }).expect(200);
    await saveSettings({ adminApproval: false }).expect(400);
    expect(await read(id)).toMatchObject({ waitingFor: 'admin', needsCluster: false });
    await send('get', `/deepclean/${id}`, rahul).expect(200);
    await approve(id, rahul).expect(403);
    expect((await approve(id, admin).expect(200)).body.data).toMatchObject({ status: 'approved', needsCluster: false });
    expect((await awards(id)).length).toBeGreaterThan(1);
  });

  it("admin approval off: the cluster manager's is final, also for those already waiting", async () => {
    const waiting = await make();
    await finish(waiting);
    await approve(waiting, rahul).expect(200);
    // The checklists' own switch does not count here.
    await send('put', '/checklists/config', admin, { submitBy: null, approveBy: null, exemptDays: [], adminApproval: false }).expect(200);
    expect((await read(waiting)).waitingFor).toBe('admin');
    await saveSettings({ adminApproval: false }).expect(200);
    expect(await read(waiting)).toMatchObject({ status: 'approved', needsAdmin: false, points: 40 });
    expect((await awards(waiting)).length).toBeGreaterThan(1);

    await ctx.db.query('delete from deep_cleans');
    const id = await make();
    await finish(id);
    expect((await approve(id, rahul).expect(200)).body.data.status).toBe('approved');
    expect((await awards(id)).length).toBeGreaterThan(1);
  });
});
