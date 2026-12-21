import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, todayInKolkata } from '../src/common/dates.js';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

type Day = {
  status: string;
  approval: string | null;
  approvalOpen: boolean;
  needsAdmin: boolean;
  done: number;
  total: number;
  managerName: string | null;
  submittedByName: string | null;
  lists: Array<{ id: string; name: string; submittedAt: string | null; submittedByName: string | null; items: Array<{ id: string; text: string; checked: boolean }> }>;
};
type Lists = Array<{ id: string; name: string; items: Array<{ id: string; text: string }> }>;

let ctx: TestContext;
let admin: string;
let rahul: string; // cluster c1: s1, s2, s3
let anjali: string; // manager of s1
let fathima: string; // manager of s2
let nisha: string; // staff of s1
const today = todayInKolkata();
const yesterday = addDays(today, -1);

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx, 'admin');
  rahul = await login(ctx, 'rahul');
  anjali = await login(ctx, 'anjali');
  fathima = await login(ctx, 'fathima');
  nisha = await login(ctx, 'nisha');
});
afterAll(async () => {
  await ctx?.close();
});
beforeEach(async () => {
  await ctx.db.query("delete from settings where key in ('checklist_submit_by', 'checklist_approve_by', 'checklist_admin_approval', 'checklist_cluster_approval')");
  await ctx.db.query('delete from checklist_days_off');
  await ctx.db.query('delete from point_awards');
  await ctx.db.query('delete from record_rejections');
  await ctx.db.query('delete from records');
  await ctx.db.query('update list_items set points = null');
  await ctx.db.query("update salons set created_at = now() - interval '60 days'");
});

const get = (path: string, cookie: string) => ctx.http().get(API + path).set('Cookie', cookie);
const tomorrowOf = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const send = (method: 'post' | 'patch' | 'put' | 'delete', path: string, cookie: string, body: object = {}) =>
  ctx.http()[method](API + path).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
const tick = (item: string, checked = true, cookie = anjali, salon = 's1', date = today) =>
  send('patch', `/records/${salon}/${date}/items/${item}`, cookie, { checked });
const submitList = (list: string, items: unknown[] = [], cookie = anjali, salon = 's1', date = today) =>
  send('post', `/records/${salon}/${date}/lists/${list}/submit`, cookie, { items });
/** Submits every list of the day, one by one (the last returns the submitted day). */
const submit = async (cookie = anjali, salon = 's1', date = today) => {
  const lists = (await get(`/records/${salon}/${date}`, cookie)).body.data?.lists as Array<{ id: string }> | undefined;
  let last = await submitList(lists?.[0]?.id ?? 'uniform', [], cookie, salon, date);
  for (const list of (lists ?? []).slice(1)) {
    if (last.status !== 200) return last;
    last = await submitList(list.id, [], cookie, salon, date);
  }
  return last;
};
const day = async (cookie = anjali, salon = 's1', date = today) => (await get(`/records/${salon}/${date}`, cookie).expect(200)).body.data as Day;
const itemIds = async () => (await day()).lists.flatMap((list) => list.items.map((item) => item.id));
const lists = async () => (await get('/checklists', admin).expect(200)).body.data as Lists;

describe('the salon day', () => {
  it('shows today as not started with the current lists, and makes nothing', async () => {
    const shown = await day();
    expect(shown.status).toBe('not_started');
    expect(shown.lists.map((list) => list.name)).toEqual(['Staff uniform and grooming', 'Daily huddle meeting', 'Salon hygiene', 'Manager opening checks']);
    expect(shown.lists.flatMap((list) => list.items)).toHaveLength(22);
    expect((await ctx.db.query('select 1 from records')).rowCount).toBe(0);
  });

  it('starts on the first tick, keeps ticks, and submits when every item is ticked', async () => {
    const ids = await itemIds();
    const first = (await tick(ids[0]!).expect(200)).body.data as Day;
    expect(first).toMatchObject({ status: 'in_progress', done: 1, total: 22, managerName: 'Anjali Krishnan' });
    await tick(ids[0]!, false).expect(200);
    expect((await day()).done).toBe(0);

    for (const id of ids.slice(0, 21)) await tick(id).expect(200);
    const lists = (await day()).lists;
    const last = lists.at(-1)!;
    const early = await submitList(last.id).expect(409);
    expect(early.body.error).toMatchObject({ code: 'CHECKLIST_INCOMPLETE', details: { missing: 1 } });

    // Each list on its own: the first one locks only itself.
    const one = (await submitList(lists[0]!.id).expect(200)).body.data as Day;
    expect(one.status).toBe('in_progress');
    expect(one.lists[0]).toMatchObject({ submittedByName: 'Anjali Krishnan' });
    expect(one.lists[1]!.submittedAt).toBeNull();
    expect((await tick(ids[0]!, false).expect(409)).body.error.code).toBe('RECORD_LOCKED');
    expect((await submitList(lists[0]!.id).expect(409)).body.error.code).toBe('RECORD_LOCKED');
    await tick(ids[6]!, false).expect(200);
    await tick(ids[6]!).expect(200);

    for (const list of lists.slice(1, -1)) await submitList(list.id).expect(200);
    // The last list, its final tick sent with the submit: the day is submitted.
    const done = (await submitList(last.id, [{ id: ids[21], checked: true }]).expect(200)).body.data as Day;
    expect(done).toMatchObject({ status: 'submitted', done: 22, total: 22, submittedByName: 'Anjali Krishnan' });
    expect((await tick(ids[0]!, false).expect(409)).body.error.code).toBe('RECORD_LOCKED');
    expect((await submit()).body.error.code).toBe('RECORD_LOCKED');
    await submitList('nope').expect(409);
  });

  it('saves several ticks together, all or none', async () => {
    const ids = await itemIds();
    const many = (items: unknown, cookie = anjali) => send('patch', `/records/s1/${today}/items`, cookie, { items });
    const saved = (await many(ids.slice(0, 5).map((id) => ({ id, checked: true }))).expect(200)).body.data as Day;
    expect(saved).toMatchObject({ status: 'in_progress', done: 5, total: 22 });
    await many([{ id: ids[0], checked: false }, { id: 'nope', checked: true }]).expect(404);
    expect((await day()).done).toBe(5);
    await many([]).expect(400);
    await many([{ id: ids[0], checked: true }, { id: ids[0], checked: false }]).expect(400);
    await many([{ id: ids[0], checked: 'yes' }]).expect(400);
    await many([{ id: ids[0], checked: true }], rahul).expect(403);
    await many(ids.map((id) => ({ id, checked: true }))).expect(200);
    await submitList('uniform').expect(200);
    expect((await many([{ id: ids[0], checked: false }]).expect(409)).body.error.code).toBe('RECORD_LOCKED');
    await many([{ id: ids[6], checked: false }]).expect(200);
    await submitList('huddle', [{ id: 'uniform-1', checked: true }]).expect(404);
    await submitList('huddle', [{ id: 'nope', checked: true }]).expect(404);
    await submitList('nobody').expect(404);
    await submitList('huddle', [{ id: ids[6], checked: 'x' }]).expect(400);
  });

  it('keeps the items a day started with when the lists change', async () => {
    const [first] = await itemIds();
    await tick(first!).expect(200);
    await send('patch', '/checklists/items/uniform-1', admin, { text: 'Renamed item' }).expect(200);
    await send('post', '/checklists/uniform/items', admin, { text: 'New item' }).expect(201);
    const started = await day();
    expect(started.lists[0]!.items[0]!.text).toBe('All staff in prescribed uniform');
    expect(started.total).toBe(22);
    const other = await day(fathima, 's2');
    expect(other.lists[0]!.items.map((item) => item.text)).toContain('New item');
    expect(other.lists[0]!.items[0]!.text).toBe('Renamed item');
    await send('patch', '/checklists/items/uniform-1', admin, { text: 'All staff in prescribed uniform' }).expect(200);
    const added = (await lists())[0]!.items.at(-1)!;
    await send('delete', `/checklists/items/${added.id}`, admin).expect(200);
  });

  it('two first ticks at once make one day', async () => {
    const ids = await itemIds();
    await Promise.all(ids.slice(0, 6).map((id) => tick(id).expect(200)));
    expect((await ctx.db.query('select count(*)::int as n from records')).rows[0].n).toBe(1);
    expect((await day()).done).toBe(6);
  });

  it('only the salon manager fills it in, only today, only their salon', async () => {
    const [first] = await itemIds();
    for (const cookie of [admin, rahul]) {
      expect((await tick(first!, true, cookie).expect(403)).body.error.code).toBe('FORBIDDEN');
      expect((await submit(cookie)).status).toBe(403);
    }
    expect((await tick(first!, true, fathima).expect(403)).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await tick(first!, true, anjali, 's1', yesterday).expect(409)).body.error.code).toBe('RECORD_LOCKED');
    expect((await tick(first!, true, anjali, 's1', addDays(today, 1)).expect(400)).body.error.code).toBe('FUTURE_DATE');
    await tick('nope').expect(404);
    await tick(first!, true, anjali, 's1', '2026-02-30').expect(400);
    await send('patch', `/records/s1/${today}/items/${first}`, anjali, { checked: 'yes' }).expect(400);
    expect((await ctx.db.query('select count(*)::int as n from record_items where checked')).rows[0].n).toBe(0);
  });

  it('staff never reach it, even with the menu forced on', async () => {
    await ctx.db.query("insert into role_menus (role, menu) values ('staff', 'checklists') on conflict do nothing");
    try {
      const [first] = await itemIds();
      await get('/checklists', nisha).expect(403);
      await get('/records', nisha).expect(403);
      await get(`/records/s1/${today}`, nisha).expect(403);
      await tick(first!, true, nisha).expect(403);
    } finally {
      await ctx.db.query("delete from role_menus where role = 'staff' and menu = 'checklists'");
    }
  });

  it('is blocked for a manager whose menu is off', async () => {
    await ctx.db.query("delete from role_menus where role = 'manager' and menu = 'checklists'");
    try {
      expect((await get(`/records/s1/${today}`, anjali).expect(403)).body.error.code).toBe('FORBIDDEN');
    } finally {
      await ctx.db.query("insert into role_menus (role, menu) values ('manager', 'checklists')");
    }
  });
});

describe('approvals', () => {
  const approve = (cookie: string, salon = 's1', date = today) => send('post', `/records/${salon}/${date}/approve`, cookie);
  const submitAll = async () => {
    for (const id of await itemIds()) await tick(id).expect(200);
    expect((await submit()).status).toBe(200);
  };

  it('cluster manager first, then admin; each once', async () => {
    expect((await approve(rahul).expect(409)).body.error.code).toBe('CHECKLIST_INCOMPLETE');
    await submitAll();
    expect((await day()).approval).toBe('waiting_cluster');
    expect((await approve(admin).expect(403)).body.error.message).toBe('The cluster manager approves first.');
    await approve(anjali).expect(403);
    await approve(nisha).expect(403);
    await approve(await login(ctx, 'meera')).expect(403); // a salon manager of another cluster

    const one = (await approve(rahul).expect(200)).body.data;
    expect(one).toMatchObject({ approval: 'waiting_admin', clusterApprovedBy: 'Rahul Menon', adminApprovedAt: null });
    expect((await approve(rahul).expect(409)).body.error.code).toBe('RECORD_LOCKED');
    const two = (await approve(admin).expect(200)).body.data;
    expect(two).toMatchObject({ approval: 'approved', adminApprovedBy: 'Head Office Admin' });
    await approve(admin).expect(409);
    await approve(rahul).expect(409);

    const listed = (await get(`/records?from=${today}&to=${today}&salonIds=s1`, anjali).expect(200)).body.data[0];
    expect(listed).toMatchObject({ approval: 'approved', clusterApprovedBy: 'Rahul Menon', adminApprovedBy: 'Head Office Admin' });
  });

  it('a salon without a cluster manager goes straight to admin', async () => {
    await ctx.db.query("update salons set cluster_id = null where id = 's1'");
    try {
      await submitAll();
      expect((await day()).approval).toBe('waiting_admin');
      await approve(rahul).expect(403);
      expect((await approve(admin).expect(200)).body.data.approval).toBe('approved');
    } finally {
      await ctx.db.query("update salons set cluster_id = 'c1' where id = 's1'");
    }
  });

  it('a cluster manager cannot approve another cluster\'s salon', async () => {
    const res = await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN)
      .send({ username: 'divya', password: 'Divya@1234' }).expect(200);
    const divya = String(res.headers['set-cookie']?.[0] ?? '').split(';')[0]!;
    await submitAll();
    expect((await approve(divya).expect(403)).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await approve(rahul, 's4').expect(403)).body.error.code).toBe('OUT_OF_SCOPE');
  });
});

describe('rejections', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const approve = (cookie: string) => send('post', `/records/s1/${today}/approve`, cookie);
  const reject = (cookie: string, body: object = { note: 'Floor not mopped' }) => send('post', `/records/s1/${today}/reject`, cookie, body);
  const upload = (cookie: string, name = 'floor.png', buffer = PNG) =>
    ctx.http().post(`${API}/records/files`).set('Origin', ORIGIN).set('Cookie', cookie).attach('file', buffer, name);
  const submitAll = async () => {
    for (const id of await itemIds()) await tick(id).expect(200);
    expect((await submit()).status).toBe(200);
  };

  it('the cluster manager rejects at their turn with a note and photos; final, seen by the manager', async () => {
    expect((await reject(rahul).expect(409)).body.error.code).toBe('CHECKLIST_INCOMPLETE');
    await submitAll();
    await reject(admin).expect(403); // the cluster manager's turn first
    await reject(anjali).expect(403);
    await reject(rahul, { note: '   ' }).expect(400);

    await upload(anjali).expect(403);
    await upload(rahul, 'notes.txt', Buffer.from('hello')).expect(415);
    const photo = (await upload(rahul).expect(201)).body.data as { key: string };
    expect(photo.key).toMatch(/^records\/c1\//);
    const adminPhoto = (await upload(admin).expect(201)).body.data as { key: string };
    expect((await reject(rahul, { note: 'x', photos: [adminPhoto.key] }).expect(400)).body.error.message).toBe('That photo does not belong to you.');
    await reject(rahul, { note: 'x', photos: Array.from({ length: 6 }, (_, i) => `records/c1/${i}.png`) }).expect(400);

    const rejected = (await reject(rahul, { note: 'Floor not mopped', photos: [photo.key] }).expect(200)).body.data;
    expect(rejected).toMatchObject({ approval: 'rejected', rejectedBy: 'Rahul Menon', rejectionNote: 'Floor not mopped' });
    expect(rejected.rejectionPhotos).toHaveLength(1);
    expect(rejected.rejectionPhotos[0].url).toContain('/api/v1/files');

    const seen = await day(anjali);
    expect(seen).toMatchObject({ approval: 'rejected', rejectionNote: 'Floor not mopped' });
    expect((seen as unknown as { rejectionPhotos: unknown[] }).rejectionPhotos).toHaveLength(1);
    const listed = (await get(`/records?from=${today}&to=${today}&salonIds=s1`, anjali).expect(200)).body.data[0];
    expect(listed).toMatchObject({ approval: 'rejected', rejectedBy: 'Rahul Menon' });

    // Final: no approval, no second rejection, no points.
    expect((await approve(rahul).expect(409)).body.error.message).toBe('This day was rejected.');
    expect((await approve(admin).expect(409)).body.error.message).toBe('This day was rejected.');
    await reject(rahul).expect(409);
    expect((await get('/points/mine', nisha).expect(200)).body.data.total).toBe(0);
  });

  it('admin rejects after the cluster manager approved; no points', async () => {
    const [first] = await lists();
    await send('put', `/checklists/items/${first!.items[0]!.id}/points`, admin, { points: 5 }).expect(200);
    await submitAll();
    await approve(rahul).expect(200);
    await reject(rahul).expect(409); // already approved at their level
    const rejected = (await reject(admin, { note: 'Photos from the visit show the shelves empty' }).expect(200)).body.data;
    expect(rejected).toMatchObject({ approval: 'rejected', rejectedBy: 'Head Office Admin', clusterApprovedBy: 'Rahul Menon' });
    expect((await get('/points/mine', nisha).expect(200)).body.data.total).toBe(0);
  });

  it('cluster manager approval off: they only view, and admin approves alone', async () => {
    const config = (changes: object) => send('put', '/checklists/config', admin, { submitBy: null, approveBy: null, exemptDays: [], ...changes });
    await config({ adminApproval: false, clusterApproval: false }).expect(400);
    await submitAll();
    expect((await day(rahul)).approval).toBe('waiting_cluster');
    expect((await config({ clusterApproval: false }).expect(200)).body.data).toMatchObject({ adminApproval: true, clusterApproval: false });
    await config({ adminApproval: false }).expect(400); // the other is already off
    expect(await day(rahul)).toMatchObject({ approval: 'waiting_admin', needsCluster: false, needsAdmin: true });
    await approve(rahul).expect(403);
    await reject(rahul).expect(403);
    expect((await approve(admin).expect(200)).body.data).toMatchObject({ approval: 'approved', needsCluster: false });
    // Switched back on, a day admin approved alone stays as it was decided.
    await config({ clusterApproval: true }).expect(200);
    expect(await day(rahul)).toMatchObject({ approval: 'approved', needsCluster: false, clusterApprovedAt: null });
  });

  it('a day the cluster manager approved or rejected keeps that after their approval is switched off', async () => {
    const off = () => send('put', '/checklists/config', admin, { submitBy: null, approveBy: null, exemptDays: [], clusterApproval: false }).expect(200);
    await submitAll();
    await approve(rahul).expect(200);
    await off();
    expect(await day(rahul)).toMatchObject({ approval: 'waiting_admin', needsCluster: true, clusterApprovedBy: 'Rahul Menon' });
    await ctx.db.query("delete from record_approvals; insert into record_rejections (record_id, level, rejected_by, note) select id, 'cluster', 'c1', 'x' from records");
    expect(await day(rahul)).toMatchObject({ approval: 'rejected', needsCluster: true });
  });

  it('a day already finally approved cannot be rejected', async () => {
    await send('put', '/checklists/config', admin, { submitBy: null, approveBy: null, exemptDays: [], adminApproval: false }).expect(200);
    await submitAll();
    await approve(rahul).expect(200);
    await reject(admin).expect(409);
  });
});

describe('points', () => {
  const approve = (cookie: string) => send('post', `/records/s1/${today}/approve`, cookie);
  const setPoints = (item: string, points: number | null, cookie = admin) => send('put', `/checklists/items/${item}/points`, cookie, { points });
  const mine = async (cookie: string) => (await get('/points/mine', cookie).expect(200)).body.data as { total: number; awards: Array<{ label: string; points: number; earnedOn: string; salonName: string }> };
  const submitAll = async () => {
    for (const id of await itemIds()) await tick(id).expect(200);
    expect((await submit()).status).toBe(200);
  };

  it('admin gives an item points, or none; a checklist is worth the sum of its items', async () => {
    const [first] = await lists();
    const [a, b] = first!.items;
    expect((await setPoints(a!.id, 4).expect(200)).body.data[0]).toMatchObject({ id: first!.id, points: 4 });
    const both = (await setPoints(b!.id, 6).expect(200)).body.data[0];
    expect(both.points).toBe(10);
    expect(both.items.slice(0, 2).map((item: { points: number | null }) => item.points)).toEqual([4, 6]);
    expect((await setPoints(a!.id, null).expect(200)).body.data[0].points).toBe(6);
    expect((await setPoints(b!.id, null).expect(200)).body.data[0].points).toBeNull();
    await setPoints(a!.id, 0).expect(400);
    await setPoints(a!.id, 2.5).expect(400);
    await setPoints(a!.id, 5, rahul).expect(403);
    await setPoints('nope', 5).expect(404);
  });

  it('the final approval gives each list\'s points to the salon\'s staff and manager, once', async () => {
    const [first, second] = await lists();
    await setPoints(first!.items[0]!.id, 4).expect(200);
    await setPoints(first!.items[1]!.id, 6).expect(200);
    await setPoints(second!.items[0]!.id, 5).expect(200);
    const started = await day();
    expect(started.lists.map((list) => (list as { points: number | null }).points).slice(0, 2)).toEqual([10, 5]);
    await submitAll();
    expect((await day()).lists[0]!.items[0]).toMatchObject({ points: 4 });
    // A change after the day started is for later days.
    await setPoints(first!.items[0]!.id, 50).expect(200);

    await approve(rahul).expect(200);
    expect((await mine(nisha)).total).toBe(0); // admin approval still to come
    await approve(admin).expect(200);

    const staff = await mine(nisha);
    expect(staff.total).toBe(15);
    expect(staff.awards).toHaveLength(2);
    expect(staff.awards).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: first!.name, points: 10, earnedOn: today, salonName: 'Edappally' }),
      expect.objectContaining({ label: second!.name, points: 5, earnedOn: today, salonName: 'Edappally' }),
    ]));
    expect((await mine(anjali)).total).toBe(15);
    expect((await mine(fathima)).total).toBe(0); // another salon
    expect((await mine(rahul)).total).toBe(0);
    await get('/points/mine', admin).expect(403);
    expect((await get(`/points/mine?month=${today.slice(0, 7)}`, nisha).expect(200)).body.data.total).toBe(15);
    await get('/points/mine?month=2026-13', nisha).expect(400);
  });

  it('with admin approval off, the cluster manager\'s approval gives them', async () => {
    await send('put', '/checklists/config', admin, { submitBy: null, approveBy: null, exemptDays: [], adminApproval: false }).expect(200);
    const [first] = await lists();
    await setPoints(first!.items[0]!.id, 7).expect(200);
    await submitAll();
    await approve(rahul).expect(200);
    expect((await mine(nisha)).total).toBe(7);
    expect((await mine(anjali)).total).toBe(7);
  });

  it('a day with no points gives none', async () => {
    await submitAll();
    await approve(rahul).expect(200);
    await approve(admin).expect(200);
    expect((await mine(nisha)).total).toBe(0);
  });
});

describe('deadlines', () => {
  const put = (body: object, cookie = admin) => send('put', '/checklists/config', cookie, body);
  const setBy = (key: string, value: string) =>
    ctx.db.query('insert into settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value', [key, value]);

  it('admin sets them; managers read them; both must be times, approvals after checklists', async () => {
    expect((await get('/checklists/config', anjali).expect(200)).body.data).toEqual({ submitBy: null, approveBy: null, exemptDays: [], adminApproval: true, clusterApproval: true });
    expect((await put({ submitBy: '16:00', approveBy: '18:00', exemptDays: [0, 6], adminApproval: true }).expect(200)).body.data).toEqual({ submitBy: '16:00', approveBy: '18:00', exemptDays: [0, 6], adminApproval: true, clusterApproval: true });
    expect((await get('/checklists/config', rahul).expect(200)).body.data).toEqual({ submitBy: '16:00', approveBy: '18:00', exemptDays: [0, 6], adminApproval: true, clusterApproval: true });
    await put({ exemptDays: [0, 1, 2, 3, 4, 5, 6] }).expect(400);
    await put({ exemptDays: [7] }).expect(400);
    await put({ exemptDays: [1, 1] }).expect(400);
    await put({ submitBy: '18:00', approveBy: '16:00' }).expect(400);
    await put({ submitBy: '4pm' }).expect(400);
    await put({ submitBy: '24:00' }).expect(400);
    await put({ submitBy: '16:00' }, rahul).expect(403);
    expect((await put({ submitBy: null, approveBy: null }).expect(200)).body.data).toEqual({ submitBy: null, approveBy: null, exemptDays: [], adminApproval: true, clusterApproval: true });
    await get('/checklists/config', nisha).expect(403);
  });

  it('after the checklist deadline nothing can be ticked or submitted, and the day is missed', async () => {
    const [first] = await itemIds();
    await tick(first!).expect(200);
    await setBy('checklist_submit_by', '00:00');
    const closed = await tick(first!, false).expect(409);
    expect(closed.body.error).toMatchObject({ code: 'RECORD_LOCKED', message: 'Checklists closed at 12:00 am today.' });
    await submitList('uniform').expect(409);
    expect(await day()).toMatchObject({ status: 'missed', fillClosed: true, submitBy: '00:00' });
  });

  it('a weekday off has no checklist: not missed, nothing to fill', async () => {
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    const yesterdayDay = new Date(`${yesterday}T00:00:00Z`).getUTCDay();
    const [first] = await itemIds();
    await tick(first!).expect(200); // started before it became a day off: the day off still wins
    await ctx.db.query("insert into checklist_days_off (from_date, days) values ('2000-01-01', $1)", [[weekday, yesterdayDay].join(',')]);
    expect((await tick(first!).expect(409)).body.error.message).toBe('There is no checklist today.');
    expect(await day()).toMatchObject({ status: 'exempt', fillClosed: true });
    expect((await day(rahul, 's1', yesterday)).status).toBe('exempt');
    const rows = (await get(`/records?from=${yesterday}&to=${today}&salonIds=s1`, admin).expect(200)).body.data as Array<{ status: string }>;
    expect(rows.map((row) => row.status)).toEqual(['exempt', 'exempt']);
  });

  it('days off are dated: a change starts tomorrow and never rewrites past days', async () => {
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    const yesterdayDay = new Date(`${yesterday}T00:00:00Z`).getUTCDay();
    // Yesterday was a day off under the old rule.
    await ctx.db.query("insert into checklist_days_off (from_date, days) values ('2000-01-01', $1)", [String(yesterdayDay)]);
    const put = await send('put', '/checklists/config', admin, { submitBy: null, approveBy: null, exemptDays: [weekday] }).expect(200);
    expect(put.body.data.exemptDays).toEqual([weekday]);
    // Today keeps the old rule (not off), and yesterday stays off.
    expect((await day()).status).not.toBe('exempt');
    expect((await day(rahul, 's1', yesterday)).status).toBe('exempt');
    const rows = await ctx.db.query('select from_date::text as d from checklist_days_off order by from_date');
    expect(rows.rows.map((row) => row.d)).toEqual(['2000-01-01', tomorrowOf(today)]);
  });

  it('switching admin approval off makes cluster approvals already given final', async () => {
    for (const id of await itemIds()) await tick(id).expect(200);
    expect((await submit()).status).toBe(200);
    await send('post', `/records/s1/${today}/approve`, rahul).expect(200);
    expect((await day()).approval).toBe('waiting_admin');
    await send('put', '/checklists/config', admin, { submitBy: null, approveBy: null, exemptDays: [], adminApproval: false }).expect(200);
    expect((await day()).approval).toBe('approved');
    await send('put', '/checklists/config', admin, { submitBy: null, approveBy: null, exemptDays: [], adminApproval: true }).expect(200);
    expect((await day()).approval).toBe('approved');
  });

  it('admin approval off: the cluster manager approves alone, and that stays final', async () => {
    for (const id of await itemIds()) await tick(id).expect(200);
    expect((await submit()).status).toBe(200);
    const off = await send('put', '/checklists/config', admin, { submitBy: null, approveBy: null, exemptDays: [], adminApproval: false }).expect(200);
    expect(off.body.data.adminApproval).toBe(false);
    expect((await day()).needsAdmin).toBe(false);
    const approved = await send('post', `/records/s1/${today}/approve`, rahul).expect(200);
    expect(approved.body.data.approval).toBe('approved');
    // Switched back on: the day approved while it was off stays approved.
    await send('put', '/checklists/config', admin, { submitBy: null, approveBy: null, exemptDays: [], adminApproval: true }).expect(200);
    expect((await day()).approval).toBe('approved');
  });

  it('admin approval off: admin cannot approve where there is a cluster manager', async () => {
    for (const id of await itemIds()) await tick(id).expect(200);
    expect((await submit()).status).toBe(200);
    await setBy('checklist_admin_approval', 'off');
    const res = await send('post', `/records/s1/${today}/approve`, admin).expect(403);
    expect(res.body.error.message).toBe("Admin approval is off: the cluster manager's approval is final.");
  });

  it('approvals open only when the checklists close', async () => {
    for (const id of await itemIds()) await tick(id).expect(200);
    expect((await submit()).status).toBe(200);
    await setBy('checklist_submit_by', '23:59');
    expect((await day()).approvalOpen).toBe(false);
    const early = await send('post', `/records/s1/${today}/approve`, rahul).expect(409);
    expect(early.body.error.message).toBe('Approvals open at 11:59 pm, when the checklists close.');
    await setBy('checklist_submit_by', '00:00');
    expect((await day()).approvalOpen).toBe(true);
    await send('post', `/records/s1/${today}/approve`, rahul).expect(200);
  });

  it('after the approvals deadline a submitted day cannot be approved', async () => {
    for (const id of await itemIds()) await tick(id).expect(200);
    expect((await submit()).status).toBe(200);
    await setBy('checklist_approve_by', '00:00');
    expect((await day()).approval).toBe('expired');
    const late = await send('post', `/records/s1/${today}/approve`, rahul).expect(409);
    expect(late.body.error.message).toBe('Approvals for this day closed at 12:00 am.');
  });
});

describe('days list', () => {
  it('shows each salon in scope per day: submitted, in progress, missed', async () => {
    const ids = await itemIds();
    for (const id of ids) await tick(id).expect(200);
    expect((await submit()).status).toBe(200);
    await tick(ids[0]!, true, fathima, 's2').expect(200);
    await ctx.db.query(
      `insert into records (id, salon_id, date, manager_id) values ('old', 's1', $1, 'm1')`,
      [yesterday],
    );

    const rows = (await get(`/records?from=${yesterday}&to=${today}`, rahul).expect(200)).body.data as Array<{ salonId: string; date: string; status: string; done: number; total: number }>;
    expect(rows.map((row) => `${row.date === today ? 'today' : 'yesterday'} ${row.salonId} ${row.status}`)).toEqual([
      'today s1 submitted',
      'today s2 in_progress',
      'today s3 not_started',
      'yesterday s1 missed',
      'yesterday s2 missed',
      'yesterday s3 missed',
    ]);
    expect(rows[1]).toMatchObject({ done: 1, total: 22 });

    const own = (await get('/records', anjali).expect(200)).body.data as Array<{ salonId: string; date: string }>;
    expect(new Set(own.map((row) => row.salonId))).toEqual(new Set(['s1']));
    expect(own).toHaveLength(7);
    expect((await get('/records?to=' + today, admin).expect(200)).body.data).toHaveLength(35);
    expect((await get('/records?salonIds=s4', admin).expect(200)).body.data).toHaveLength(7);
    const two = (await get('/records?salonIds=s1,s2,s1', rahul).expect(200)).body.data as Array<{ salonId: string }>;
    expect(two).toHaveLength(14);
    expect(new Set(two.map((row) => row.salonId))).toEqual(new Set(['s1', 's2']));
  });

  it('pages by month on the server, narrowed by from and to', async () => {
    const month = today.slice(0, 7);
    const rows = (await get(`/records?month=${month}&salonIds=s1`, admin).expect(200)).body.data as Array<{ date: string }>;
    expect(rows).toHaveLength(Number(today.slice(8)));
    expect(rows.every((row) => row.date.startsWith(month))).toBe(true);
    expect(rows[0]!.date).toBe(today);

    const previous = addDays(`${month}-01`, -1);
    const last = (await get(`/records?month=${previous.slice(0, 7)}&salonIds=s1`, admin).expect(200)).body.data as Array<{ date: string }>;
    expect(last).toHaveLength(Number(previous.slice(8)));
    expect(last[0]!.date).toBe(previous);

    const narrow = (await get(`/records?month=${month}&from=${today}&to=${today}&salonIds=s1,s2`, admin).expect(200)).body.data;
    expect(narrow).toHaveLength(2);

    await get(`/records?month=${addDays(`${month}-01`, 32).slice(0, 7)}`, admin).expect(400);
    await get(`/records?month=${month}&from=${previous}`, admin).expect(400);
    await get('/records?month=2026-13', admin).expect(400);
    await get('/records?month=2026-1', admin).expect(400);
  });

  it('pages about 100 cards at a time, newest first, back to the salons\' first day', async () => {
    type Page = { items: Array<{ salonId: string; date: string }>; nextBefore: string | null };
    const page = async (query: string, cookie = admin) => (await get(`/records?${query}`, cookie).expect(200)).body.data as Page;
    // 5 salons: 20 days a page; the salons are 60 days old (set in beforeEach).
    const one = await page('limit=100');
    expect(one.items).toHaveLength(100);
    expect(one.items[0]!.date).toBe(today);
    expect(one.nextBefore).toBe(addDays(today, -19));
    const two = await page(`limit=100&before=${one.nextBefore}`);
    expect(two.items[0]!.date).toBe(addDays(today, -20));
    expect(new Set([...one.items, ...two.items].map((row) => `${row.salonId}${row.date}`)).size).toBe(200);

    // One salon: 92 days at most, then the first day ends it.
    const own = await page('limit=100', anjali);
    expect(own.items).toHaveLength(61);
    expect(own.nextBefore).toBeNull();
    const cluster = await page('limit=100&salonIds=s1,s2', rahul);
    expect(cluster.items).toHaveLength(100);
    const rest = await page(`limit=100&salonIds=s1,s2&before=${cluster.nextBefore}`, rahul);
    expect(rest.items).toHaveLength(22);
    expect(rest.nextBefore).toBeNull();
    expect((await page(`limit=100&before=${addDays(today, -61)}`)).items).toEqual([]);

    await get('/records?limit=100&month=2026-12', admin).expect(400);
    await get('/records?limit=0', admin).expect(400);
    await get('/records?limit=201', admin).expect(400);
    await get('/records?limit=100&before=x', admin).expect(400);
    await get('/records?limit=100&salonIds=s4', rahul).expect(403);
  });

  it('a salon has no days before it was created', async () => {
    await ctx.db.query("update salons set created_at = now() where id = 's1'");
    const rows = (await get(`/records?from=${addDays(today, -3)}`, anjali).expect(200)).body.data;
    expect(rows).toHaveLength(1);
  });

  it('refuses bad ranges and salons out of scope', async () => {
    expect((await get('/records?salonIds=s4', rahul).expect(403)).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await get('/records?salonIds=s1,s4', rahul).expect(403)).body.error.code).toBe('OUT_OF_SCOPE');
    await get('/records?salonIds=s1,,s2', admin).expect(400);
    await get('/records?salonId=s1', admin).expect(400);
    await get(`/records/s4/${today}`, anjali).expect(403);
    await get(`/records?from=${today}&to=${yesterday}`, admin).expect(400);
    await get(`/records?to=${addDays(today, 1)}`, admin).expect(400);
    await get(`/records?from=${addDays(today, -92)}`, admin).expect(400);
    await get(`/records?from=${addDays(today, -91)}`, admin).expect(200);
    await get('/records?from=yesterday', admin).expect(400);
    await get('/records?role=admin', admin).expect(400);
  });

  it('past days are read only; an unstarted one has no items', async () => {
    const past = await day(rahul, 's1', yesterday);
    expect(past).toMatchObject({ status: 'missed', done: 0, total: 0, lists: [] });
  });

  it('takes at most 3 statements', async () => {
    ctx.queries.reset();
    await get('/records', admin).expect(200);
    expect(ctx.queries.count).toBeLessThanOrEqual(3);
  });
});

describe('list editor', () => {
  it('admin adds, renames, orders and deletes lists and items', async () => {
    const created = (await send('post', '/checklists', admin, { name: '  Retail  ', items: [{ text: ' Shelf faced ', points: 5 }, { text: 'Prices shown' }] }).expect(201)).body.data as Lists;
    const retail = created.at(-1)!;
    expect(retail).toMatchObject({ name: 'Retail', items: [{ text: 'Shelf faced', points: 5 }, { text: 'Prices shown', points: null }] });

    await send('patch', `/checklists/${retail.id}`, admin, { name: 'Retail shelf' }).expect(200);
    const order = (await lists()).map((list) => list.id);
    const moved = [retail.id, ...order.filter((id) => id !== retail.id)];
    expect(((await send('put', '/checklists/order', admin, { ids: moved }).expect(200)).body.data as Lists).map((list) => list.id)).toEqual(moved);
    const itemOrder = retail.items.map((item) => item.id).reverse();
    const reordered = (await send('put', `/checklists/${retail.id}/order`, admin, { ids: itemOrder }).expect(200)).body.data as Lists;
    expect(reordered[0]!.items.map((item) => item.text)).toEqual(['Prices shown', 'Shelf faced']);

    const [firstItem, lastItem] = reordered[0]!.items;
    await send('delete', `/checklists/items/${firstItem!.id}`, admin).expect(200);
    expect((await send('delete', `/checklists/items/${lastItem!.id}`, admin).expect(400)).body.error.code).toBe('LAST_ITEM');
    await send('delete', `/checklists/${retail.id}`, admin).expect(200);
    expect((await lists()).map((list) => list.id)).toEqual(order.filter((id) => id !== retail.id));
  });

  it('keeps at least one list, and checks input', async () => {
    const all = await lists();
    await send('post', '/checklists', admin, { name: 'X', items: [] }).expect(400);
    await send('post', '/checklists', admin, { name: ' ', items: [{ text: 'a' }] }).expect(400);
    await send('post', '/checklists', admin, { name: 'X', items: [{ text: ' ' }] }).expect(400);
    await send('post', '/checklists', admin, { name: 'X', items: [{ text: 'a', points: 0 }] }).expect(400);
    await send('post', '/checklists', admin, { name: 'X', items: [{ text: 'a', points: 1001 }] }).expect(400);
    await send('post', '/checklists', admin, { name: 'X', items: [{ text: 'a', points: 2.5 }] }).expect(400);
    await send('post', '/checklists/uniform/items', admin, { text: 'x'.repeat(201) }).expect(400);
    await send('put', '/checklists/order', admin, { ids: all.slice(1).map((list) => list.id) }).expect(400);
    await send('put', '/checklists/order', admin, { ids: [...all.map((list) => list.id), 'closing'] }).expect(400);
    await send('patch', '/checklists/closing', admin, { name: 'Not a day list' }).expect(404);
    await send('delete', '/checklists/items/closing-1', admin).expect(404);
    await ctx.db.query("update lists set kind = 'closing' where kind = 'day' and id <> 'uniform'");
    try {
      expect((await send('delete', '/checklists/uniform', admin).expect(400)).body.error.code).toBe('LAST_ITEM');
    } finally {
      await ctx.db.query("update lists set kind = 'day' where id in ('huddle', 'hygiene', 'opening')");
    }
    expect(await lists()).toEqual(all);
  });

  it('only admin edits; managers read; staff never', async () => {
    for (const cookie of [rahul, anjali]) {
      await get('/checklists', cookie).expect(200);
      expect((await send('post', '/checklists/uniform/items', cookie, { text: 'x' }).expect(403)).body.error.code).toBe('FORBIDDEN');
    }
    await get('/checklists', nisha).expect(403);
  });
});
