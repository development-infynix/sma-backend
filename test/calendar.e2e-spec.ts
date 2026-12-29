import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryDisk, Storage } from '@nestjs/storage';
import { CalendarSweeper } from '../src/calendar/calendar.sweeper.js';
import { addDays, todayInKolkata } from '../src/common/dates.js';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

type Action = { action: string; label: string; fields: Record<string, string> };
type Event = {
  id: string;
  type: string;
  title: string;
  status: string;
  endsAt: string;
  createdBy: { id: string } | null;
  assignee: { id: string } | null;
  salon: { id: string } | null;
  rejectCount: number;
  hold: { until: string; reason: string | null } | null;
  cancelReason: string | null;
  remarks: string | null;
  extension: { until: string; reason: string } | null;
  phase: string | null;
  location: string | null;
  members: Array<{ id: string }> | null;
  audience: { all: boolean; salons: Array<{ id: string }> } | null;
  image: { url: string; name: string; contentType: string } | null;
  acknowledgement: {
    mine: string | null;
    canAcknowledge: boolean;
    tracking: { done: number; total: number; people: Array<{ id: string; at: string | null }> } | null;
  } | null;
  permissions: { canEdit: boolean; canDelete: boolean; actions: Action[] };
};
type Entry = { action: string; fromStatus: string | null; toStatus: string | null; note: string | null; meta: Record<string, unknown>; actor: { id: string } | null };

let ctx: TestContext;
let admin: string;
let rahul: string; // cluster c1: s1, s2, s3
let anjali: string; // manager m1 of s1
let fathima: string; // manager m2 of s2
let meera: string; // manager m4 of s4 (cluster c2)
let nisha: string; // staff st1 of s1

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx, 'admin');
  rahul = await login(ctx, 'rahul');
  anjali = await login(ctx, 'anjali');
  fathima = await login(ctx, 'fathima');
  meera = await login(ctx, 'meera');
  nisha = await login(ctx, 'nisha');
});
afterAll(async () => {
  await ctx?.close();
});
beforeEach(async () => {
  await ctx.db.query('delete from calendar_events');
});

const get = (path: string, cookie: string) => ctx.http().get(API + path).set('Cookie', cookie);
const send = (method: 'post' | 'patch' | 'delete', path: string, cookie: string, body: object = {}) =>
  ctx.http()[method](API + path).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
/** A moment `hours` from now. */
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const assign = (cookie: string, assigneeId: string, extra: object = {}) =>
  send('post', '/calendar', cookie, { type: 'task', title: 'Count the shelf stock', assigneeId, deadline: inHours(48), ...extra });
const task = async (cookie: string, assigneeId: string, extra: object = {}) =>
  (await assign(cookie, assigneeId, extra).expect(201)).body.data as Event;
const act = (cookie: string, event: Pick<Event, 'id' | 'status'>, action: string, fields: object = {}) =>
  send('post', `/calendar/${event.id}/actions`, cookie, { action, from: event.status, ...fields });
const step = async (cookie: string, event: Pick<Event, 'id' | 'status'>, action: string, fields: object = {}) =>
  (await act(cookie, event, action, fields).expect(200)).body.data as Event;
const history = async (cookie: string, id: string) =>
  ((await get(`/calendar/${id}/history`, cookie).expect(200)).body.data.items as Entry[]);
const actions = (event: Event) => event.permissions.actions.map((a) => a.action).sort();
/** Moves a task's trail back, as if it had all happened `interval` ago. */
const age = (id: string, interval: string) =>
  ctx.db.query(`update calendar_event_log set created_at = created_at - $2::interval where event_id = $1`, [id, interval]);
/** Moves a task's deadline (and start, and trail) into the past, as if time had passed. */
const overdue = async (id: string) => {
  await age(id, '3 days');
  await ctx.db.query(`update calendar_events set starts_at = now() - interval '3 days', ends_at = now() - interval '1 hour' where id = $1`, [id]);
};

describe('assigning tasks (D3)', () => {
  it('goes down the chain, or to oneself', async () => {
    await assign(anjali, 'st1').expect(201);
    await assign(anjali, 'm1').expect(201);
    expect((await assign(anjali, 'st2').expect(403)).body.error.code).toBe('OUT_OF_SCOPE');
    await assign(anjali, 'c1').expect(403);
    await assign(nisha, 'st1').expect(201);
    await assign(nisha, 'st2').expect(403);
    await assign(nisha, 'm1').expect(403);
    await assign(rahul, 'm1').expect(201);
    await assign(rahul, 'st2').expect(201);
    await assign(rahul, 'st4').expect(403);
    await assign(rahul, 'm4').expect(403);
    await assign(admin, 'c1').expect(201);
    await assign(admin, 'u_admin').expect(201);
  });

  it('keeps the assignee salon (D13), and refuses a past deadline, an unknown person and bad fields', async () => {
    expect((await task(anjali, 'st1')).salon?.id).toBe('s1');
    expect((await task(rahul, 'm1')).salon?.id).toBe('s1');
    expect((await task(admin, 'c1')).salon).toBeNull();
    await assign(anjali, 'st1', { deadline: inHours(-1) }).expect(400);
    await assign(anjali, 'nobody').expect(400);
    await assign(anjali, 'st1', { title: '   ' }).expect(400);
    await assign(anjali, 'st1', { deadline: '2026-12-12 18:00' }).expect(400);
    await assign(anjali, 'st1', { colour: 'red' }).expect(400);
    await assign(anjali, 'st1', { type: 'meeting' }).expect(400);
  });

  it('the people picker lists whom the caller may assign to, selected first', async () => {
    const ids = async (cookie: string, query = '') =>
      ((await get(`/calendar/people${query}`, cookie).expect(200)).body.data as Array<{ id: string }>).map((p) => p.id);
    expect((await ids(anjali)).sort()).toEqual(['m1', 'st1']);
    expect(await ids(nisha)).toEqual(['st1']);
    const cluster = await ids(rahul);
    expect(cluster).toEqual(expect.arrayContaining(['c1', 'm1', 'm2', 'st1', 'st2']));
    expect(cluster).not.toContain('st4');
    expect((await ids(rahul, '?limit=1&selected=st2'))).toEqual(['st2']);
    expect(await ids(rahul, '?q=%25')).toEqual([]);
  });

  it('the people picker searches by name, email and salon', async () => {
    const ids = async (q: string) =>
      ((await get(`/calendar/people?limit=50&q=${encodeURIComponent(q)}`, rahul).expect(200)).body.data as Array<{ id: string }>)
        .map((p) => p.id).sort((a, b) => a.localeCompare(b));
    expect(await ids('anjali@example')).toEqual(['m1']);
    // Edappally (s1): its manager and its staff; the cluster manager who runs it.
    expect(await ids('edappally')).toEqual(expect.arrayContaining(['m1', 'st1', 'c1']));
    expect(await ids('edappally')).not.toContain('m2');
  });
});

describe('who sees a task (D4)', () => {
  it('the creator, the assignee and admin only; 404 for everyone else (managers above included)', async () => {
    const forStaff = await task(anjali, 'st1');
    for (const cookie of [anjali, nisha, admin]) await get(`/calendar/${forStaff.id}`, cookie).expect(200);
    for (const cookie of [rahul, fathima, meera]) {
      await get(`/calendar/${forStaff.id}`, cookie).expect(404);
      await get(`/calendar/${forStaff.id}/history`, cookie).expect(404);
      await act(cookie, forStaff, 'start').expect(404);
    }

    // A cluster manager's task for a salon's staff: that salon's manager does not see it.
    const overManager = await task(rahul, 'st1');
    await get(`/calendar/${overManager.id}`, anjali).expect(404);
    await get(`/calendar/${overManager.id}`, nisha).expect(200);

    const forManager = await task(rahul, 'm1');
    await get(`/calendar/${forManager.id}`, anjali).expect(200);
    await get(`/calendar/${forManager.id}`, nisha).expect(404);
    await get(`/calendar/${forManager.id}`, fathima).expect(404);

    const forCluster = await task(admin, 'c1');
    await get(`/calendar/${forCluster.id}`, rahul).expect(200);
    await get(`/calendar/${forCluster.id}`, anjali).expect(404);
  });

  it('lists by deadline day, with filters that cannot reveal others', async () => {
    const mine = await task(anjali, 'st1');
    const other = await task(fathima, 'st2');
    const day = todayInKolkata(new Date(mine.endsAt));
    const ids = async (cookie: string, query = '') =>
      ((await get(`/calendar?from=${day}&to=${day}${query}`, cookie).expect(200)).body.data.items as Event[]).map((e) => e.id);
    expect(await ids(anjali)).toEqual([mine.id]);
    expect(await ids(anjali, '&assigneeId=st2')).toEqual([]);
    expect(await ids(rahul)).toEqual([]);
    expect((await ids(admin)).sort()).toEqual([mine.id, other.id].sort());
    expect(await ids(nisha, '&mine=true')).toEqual([mine.id]);
    expect(await ids(rahul, '&mine=true')).toEqual([]);
    expect(await ids(anjali, '&status=failed')).toEqual([]);
    const yesterday = addDays(day, -1);
    expect((await get(`/calendar?from=${yesterday}&to=${yesterday}`, anjali).expect(200)).body.data.items).toEqual([]);
    await get(`/calendar?from=${day}&to=${addDays(day, 62)}`, anjali).expect(400);
    await get(`/calendar?from=${day}&to=${addDays(day, -1)}`, anjali).expect(400);
    await get('/calendar?from=2026-02-31&to=2026-03-01', anjali).expect(400);
    await get(`/calendar?from=${day}&to=${day}&mine=maybe`, anjali).expect(400);
  });
});

describe('the reviewed workflow', () => {
  it('start, submit, reject (note required), resubmit, approve; each step logged', async () => {
    let t = await task(anjali, 'st1');
    expect(actions(t)).toEqual(['cancel', 'extend', 'hold', 'reassign']);
    expect(t.permissions).toMatchObject({ canEdit: true, canDelete: false });
    const seen = (await get(`/calendar/${t.id}`, nisha).expect(200)).body.data as Event;
    expect(actions(seen)).toEqual(['hold', 'request_cancel', 'request_extension', 'start']);
    expect(seen.permissions).toMatchObject({ canEdit: false, canDelete: false });

    t = await step(nisha, t, 'start');
    t = await step(nisha, t, 'submit', { note: 'Done, please check' });
    expect(t.status).toBe('on_review');
    await act(anjali, t, 'reject').expect(400);
    t = await step(anjali, t, 'reject', { note: 'Recount aisle 3' });
    expect(t).toMatchObject({ status: 'assigned', rejectCount: 1 });
    t = await step(nisha, t, 'start');
    t = await step(nisha, t, 'submit');
    t = await step(anjali, t, 'approve', { remarks: 'Good' });
    expect(t).toMatchObject({ status: 'completed', remarks: 'Good' });
    expect(actions(t)).toEqual([]);

    const trail = await history(nisha, t.id);
    expect(trail.map((e) => e.action)).toEqual(['approve', 'submit', 'start', 'reject', 'submit', 'start', 'created']);
    expect(trail[3]).toMatchObject({ fromStatus: 'on_review', toStatus: 'assigned', note: 'Recount aisle 3', actor: { id: 'm1' } });
    expect(trail.at(-1)).toMatchObject({ action: 'created', toStatus: 'assigned', meta: { assigneeId: 'st1' } });
  });

  it('refuses the wrong person (403), an impossible step (400) and a stale view (409)', async () => {
    const t = await task(anjali, 'st1');
    await act(anjali, t, 'start').expect(403);
    await act(rahul, t, 'cancel').expect(404);
    expect((await act(nisha, t, 'submit').expect(400)).body.error.code).toBe('INVALID_TRANSITION');
    await act(nisha, t, 'start', { note: 'extra' }).expect(400);
    await step(nisha, t, 'start');
    const stale = await act(nisha, t, 'start').expect(409);
    expect(stale.body.error.details.event.status).toBe('in_progress');
  });

  it('two approvals at once: one wins, the other is 409', async () => {
    let t = await task(anjali, 'st1');
    t = await step(nisha, t, 'start');
    t = await step(nisha, t, 'submit');
    const results = await Promise.all([act(anjali, t, 'approve'), act(admin, t, 'approve')]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
  });

  it('admin acts as the creator on any task (D17)', async () => {
    let t = await task(anjali, 'st1');
    t = await step(nisha, t, 'start');
    t = await step(nisha, t, 'submit');
    t = await step(admin, t, 'approve');
    expect(t.status).toBe('completed');
  });
});

describe('a self-assigned task', () => {
  it('skips review, cancel requests and extension requests', async () => {
    let t = await task(nisha, 'st1');
    expect(actions(t)).toEqual(['cancel', 'extend', 'hold', 'reassign', 'start']);
    t = await step(nisha, t, 'start');
    expect(actions(t)).toEqual(['cancel', 'complete', 'extend', 'hold', 'reassign']);
    expect((await act(nisha, t, 'submit').expect(400)).body.error.code).toBe('INVALID_TRANSITION');
    t = await step(nisha, t, 'complete');
    expect(t.status).toBe('completed');
  });
});

describe('hold (D8)', () => {
  it('needs a date before the deadline; the assignee also needs a reason; the creator lifts it', async () => {
    let t = await task(anjali, 'st1');
    t = await step(nisha, t, 'start');
    await act(nisha, t, 'hold', { holdUntil: inHours(5) }).expect(400);
    await act(nisha, t, 'hold', { holdUntil: inHours(-1), holdReason: 'Stock late' }).expect(400);
    await act(nisha, t, 'hold', { holdUntil: inHours(72), holdReason: 'Stock late' }).expect(400);
    t = await step(nisha, t, 'hold', { holdUntil: inHours(5), holdReason: 'Stock late' });
    expect(t.hold).toMatchObject({ reason: 'Stock late' });
    expect(actions(t)).toEqual(['request_cancel']);
    expect(actions((await get(`/calendar/${t.id}`, anjali).expect(200)).body.data as Event)).toEqual(['cancel', 'extend', 'reassign', 'resume']);
    await act(nisha, t, 'resume').expect(403);
    t = await step(anjali, t, 'resume');
    expect(t).toMatchObject({ status: 'in_progress', hold: null });
  });

  it('ends by itself at its date, written down by the system', async () => {
    let t = await task(anjali, 'st1');
    t = await step(anjali, t, 'hold', { holdUntil: inHours(5) });
    await age(t.id, '10 minutes');
    await ctx.db.query(`update calendar_events set hold_until = now() - interval '1 minute' where id = $1`, [t.id]);
    const read = (await get(`/calendar/${t.id}`, nisha).expect(200)).body.data as Event;
    expect(read).toMatchObject({ status: 'assigned', hold: null });
    await step(nisha, read, 'start');
    const trail = await history(nisha, t.id);
    expect(trail.map((e) => e.action)).toEqual(['start', 'hold_ended', 'hold', 'created']);
    expect(trail[1]).toMatchObject({ actor: null, fromStatus: 'on_hold', toStatus: 'assigned' });
  });
});

describe('failed (D6)', () => {
  it('shows failed past the deadline; a new deadline revives it; the trail keeps the failure', async () => {
    const t = await task(anjali, 'st1');
    await overdue(t.id);
    const failed = (await get(`/calendar/${t.id}`, anjali).expect(200)).body.data as Event;
    expect(failed.status).toBe('failed');
    expect(actions(failed)).toEqual(['cancel', 'extend', 'reassign']);
    await send('patch', `/calendar/${t.id}`, anjali, { deadline: inHours(-2) }).expect(400);
    const revived = (await send('patch', `/calendar/${t.id}`, anjali, { deadline: inHours(24) }).expect(200)).body.data as Event;
    expect(revived.status).toBe('assigned');
    const trail = await history(anjali, t.id);
    expect(trail.map((e) => e.action)).toEqual(['edited', 'failed', 'created']);
    expect(trail[1]).toMatchObject({ actor: null, fromStatus: 'assigned', toStatus: 'failed' });
    expect(trail[0]).toMatchObject({ fromStatus: 'failed', toStatus: 'assigned' });
  });

  it('on review and cancel requested never fail', async () => {
    let t = await task(anjali, 'st1');
    t = await step(nisha, t, 'start');
    t = await step(nisha, t, 'submit');
    await overdue(t.id);
    expect(((await get(`/calendar/${t.id}`, anjali).expect(200)).body.data as Event).status).toBe('on_review');
  });
});

describe('extension requests (D15, D16)', () => {
  it('one at a time, after the deadline; survives review; approval moves the deadline', async () => {
    let t = await task(anjali, 'st1');
    await act(nisha, t, 'request_extension', { until: inHours(24), reason: 'Busy' }).expect(400);
    await act(nisha, t, 'request_extension', { until: inHours(96) }).expect(400);
    t = await step(nisha, t, 'request_extension', { until: inHours(96), reason: 'Busy weekend' });
    expect(t.extension).toMatchObject({ reason: 'Busy weekend' });
    await act(nisha, t, 'request_extension', { until: inHours(120), reason: 'Again' }).expect(400);
    t = await step(nisha, t, 'start');
    t = await step(nisha, t, 'submit');
    expect(t.extension).not.toBeNull();
    await act(anjali, t, 'approve_extension', { deadline: inHours(24) }).expect(400);
    t = await step(anjali, t, 'approve_extension');
    expect(t.extension).toBeNull();
    expect(Date.parse(t.endsAt)).toBeGreaterThan(Date.now() + 90 * 3_600_000);
    await act(anjali, t, 'approve_extension').expect(409);
  });

  it('revives a failed task, and can be declined or withdrawn', async () => {
    let t = await task(anjali, 'st1');
    await overdue(t.id);
    t = (await get(`/calendar/${t.id}`, nisha).expect(200)).body.data as Event;
    t = await step(nisha, t, 'request_extension', { until: inHours(30), reason: 'Sick day' });
    t = await step(anjali, t, 'approve_extension');
    expect(t.status).toBe('assigned');

    t = await step(nisha, t, 'request_extension', { until: inHours(60), reason: 'More' });
    t = await step(anjali, t, 'decline_extension', { note: 'No' });
    expect(t.extension).toBeNull();
    t = await step(nisha, t, 'request_extension', { until: inHours(60), reason: 'More' });
    t = await step(nisha, t, 'withdraw_extension');
    expect(t.extension).toBeNull();
  });

  it('is closed and logged when the task is completed or cancelled', async () => {
    let t = await task(anjali, 'st1');
    t = await step(nisha, t, 'request_extension', { until: inHours(96), reason: 'Busy' });
    t = await step(anjali, t, 'cancel', { reason: 'Not needed' });
    expect(t).toMatchObject({ status: 'cancelled', extension: null, cancelReason: 'Not needed' });
    expect((await history(anjali, t.id)).map((e) => e.action).slice(0, 2)).toEqual(['extension_closed', 'cancel']);
  });
});

describe('cancel requests (D7)', () => {
  it('a reason is needed; declined goes back; approved cancels; then delete or reassign', async () => {
    let t = await task(anjali, 'st1');
    t = await step(nisha, t, 'start');
    await act(nisha, t, 'request_cancel').expect(400);
    t = await step(nisha, t, 'request_cancel', { reason: 'Shelf removed' });
    expect(t).toMatchObject({ status: 'cancel_requested', cancelReason: 'Shelf removed' });
    t = await step(anjali, t, 'decline_cancel');
    expect(t).toMatchObject({ status: 'in_progress', cancelReason: null });
    t = await step(nisha, t, 'request_cancel', { reason: 'Shelf removed' });
    t = await step(anjali, t, 'approve_cancel');
    expect(t.status).toBe('cancelled');
    expect(t.permissions.canDelete).toBe(true);
    expect(actions(t)).toEqual(['reassign']);
    await act(anjali, t, 'reassign', { assigneeId: 'st2' }).expect(403);
    t = await step(anjali, t, 'reassign', { assigneeId: 'm1' });
    expect(t).toMatchObject({ status: 'assigned', assignee: { id: 'm1' }, rejectCount: 0, cancelReason: null });
  });

  it('from a hold, a declined request returns to the status before the hold', async () => {
    let t = await task(anjali, 'st1');
    t = await step(nisha, t, 'start');
    t = await step(nisha, t, 'hold', { holdUntil: inHours(5), holdReason: 'Waiting' });
    t = await step(nisha, t, 'request_cancel', { reason: 'Not possible' });
    expect(t.hold).toBeNull();
    t = await step(anjali, t, 'decline_cancel');
    expect(t.status).toBe('in_progress');
  });
});

describe('reassign, edit and delete', () => {
  it('reassigning resets the task; a passed deadline needs a new one', async () => {
    let t = await task(anjali, 'st1');
    t = await step(nisha, t, 'start');
    await act(anjali, t, 'reassign', { assigneeId: 'st1' }).expect(400);
    t = await step(anjali, t, 'reassign', { assigneeId: 'm1' });
    expect(t).toMatchObject({ status: 'assigned', assignee: { id: 'm1' } });
    await get(`/calendar/${t.id}`, nisha).expect(404);
    const trail = await history(anjali, t.id);
    expect(trail[0]).toMatchObject({ action: 'reassign', meta: { fromAssigneeId: 'st1', toAssigneeId: 'm1' } });

    const late = await task(anjali, 'st1');
    await overdue(late.id);
    const failed = { id: late.id, status: 'failed' };
    await act(anjali, failed, 'reassign', { assigneeId: 'm1' }).expect(400);
    await step(anjali, failed, 'reassign', { assigneeId: 'm1', deadline: inHours(10) });
  });

  it('only the creator edits, and not on review; the trail records what changed', async () => {
    let t = await task(anjali, 'st1');
    await send('patch', `/calendar/${t.id}`, nisha, { title: 'Mine now' }).expect(403);
    const edited = (await send('patch', `/calendar/${t.id}`, anjali, { title: 'Count aisle 3', priority: 'high' }).expect(200)).body.data as Event;
    expect(edited.title).toBe('Count aisle 3');
    expect((await history(anjali, t.id))[0]).toMatchObject({ action: 'edited', meta: { changes: { title: ['Count the shelf stock', 'Count aisle 3'], priority: ['normal', 'high'] } } });
    t = await step(nisha, t, 'start');
    t = await step(nisha, t, 'submit');
    expect((await send('patch', `/calendar/${t.id}`, anjali, { title: 'Late change' }).expect(400)).body.error.code).toBe('INVALID_TRANSITION');
  });

  it('deletes only once cancelled, by the creator', async () => {
    const fresh = await task(anjali, 'st1');
    expect((await send('delete', `/calendar/${fresh.id}`, anjali).expect(400)).body.error.code).toBe('INVALID_TRANSITION');
    const started = await step(nisha, fresh, 'start');
    expect((await send('delete', `/calendar/${started.id}`, anjali).expect(400)).body.error.code).toBe('INVALID_TRANSITION');

    const cancelled = await step(anjali, started, 'cancel');
    expect(cancelled.permissions.canDelete).toBe(true);
    await send('delete', `/calendar/${cancelled.id}`, nisha).expect(403);
    await send('delete', `/calendar/${cancelled.id}`, fathima).expect(404);
    await send('delete', `/calendar/${cancelled.id}`, anjali).expect(200);
    await get(`/calendar/${cancelled.id}`, anjali).expect(404);
  });
});

describe('the background job (Phase 2)', () => {
  const stored = async (id: string) =>
    (await ctx.db.query<{ status: string; holdUntil: Date | null }>('select status, hold_until as "holdUntil" from calendar_events where id = $1', [id])).rows[0]!;
  const sweep = () => ctx.app.get(CalendarSweeper).sweep();

  it('fails overdue open tasks and ends passed holds, logged by the system; leaves the rest alone', async () => {
    const late = await task(anjali, 'st1');
    await overdue(late.id);
    let started = await step(nisha, await task(anjali, 'st1'), 'start');
    await overdue(started.id);
    let reviewed = await step(nisha, await step(nisha, await task(anjali, 'st1'), 'start'), 'submit');
    await overdue(reviewed.id);
    const held = await step(anjali, await task(anjali, 'st1'), 'hold', { holdUntil: inHours(5) });
    await age(held.id, '10 minutes');
    await ctx.db.query(`update calendar_events set hold_until = now() - interval '1 minute' where id = $1`, [held.id]);
    const onTime = await task(anjali, 'st1');

    expect(await sweep()).toBe(3);
    expect((await stored(late.id)).status).toBe('failed');
    expect((await stored(started.id)).status).toBe('failed');
    expect((await stored(reviewed.id)).status).toBe('on_review');
    expect(await stored(held.id)).toEqual({ status: 'assigned', holdUntil: null });
    expect((await stored(onTime.id)).status).toBe('assigned');

    expect((await history(anjali, started.id))[0]).toMatchObject({ action: 'failed', actor: null, fromStatus: 'in_progress', toStatus: 'failed' });
    expect((await history(anjali, held.id))[0]).toMatchObject({ action: 'hold_ended', actor: null, toStatus: 'assigned' });

    // Nothing left to do: a second sweep settles nothing and logs nothing new.
    expect(await sweep()).toBe(0);
    expect((await history(anjali, late.id)).map((e) => e.action)).toEqual(['failed', 'created']);
    started = (await get(`/calendar/${started.id}`, anjali).expect(200)).body.data as Event;
    reviewed = (await get(`/calendar/${reviewed.id}`, anjali).expect(200)).body.data as Event;
    expect([started.status, reviewed.status]).toEqual(['failed', 'on_review']);
  });

  it('reading History settles an overdue task without a sweep', async () => {
    const t = await task(anjali, 'st1');
    await overdue(t.id);
    // No sweep ran: stored status is stale, the read already shows failed.
    expect((await stored(t.id)).status).toBe('assigned');
    expect((await get(`/calendar/${t.id}`, anjali).expect(200)).body.data.status).toBe('failed');
    // Opening History writes the failure down, dated at the deadline.
    expect((await history(anjali, t.id))[0]).toMatchObject({ action: 'failed', actor: null, fromStatus: 'assigned', toStatus: 'failed' });
    expect((await stored(t.id)).status).toBe('failed');
    expect((await history(anjali, t.id)).map((e) => e.action)).toEqual(['failed', 'created']);
  });

  it('a hold that ends past the deadline goes straight on to failed', async () => {
    const t = await step(anjali, await task(anjali, 'st1'), 'hold', { holdUntil: inHours(5) });
    await overdue(t.id);
    await ctx.db.query(`update calendar_events set hold_until = now() - interval '2 hours' where id = $1`, [t.id]);
    expect(await sweep()).toBe(1);
    expect((await stored(t.id)).status).toBe('failed');
    const trail = await history(anjali, t.id);
    expect(trail.slice(0, 2).map((e) => [e.action, e.fromStatus, e.toStatus])).toEqual([
      ['failed', 'assigned', 'failed'],
      ['hold_ended', 'on_hold', 'assigned'],
    ]);
  });

  it('skips the sweep while another instance holds the lock', async () => {
    const t = await task(anjali, 'st1');
    await overdue(t.id);
    const other = await ctx.db.connect();
    try {
      await other.query('begin');
      await other.query('select pg_advisory_xact_lock(7310001)');
      expect(await sweep()).toBeNull();
      expect((await stored(t.id)).status).toBe('assigned');
    } finally {
      await other.query('rollback');
      other.release();
    }
    expect(await sweep()).toBe(1);
  });
});

const meet = (cookie: string, memberIds: string[], extra: object = {}) =>
  send('post', '/calendar', cookie, {
    type: 'meeting', title: 'Monthly review', startsAt: inHours(3), durationMinutes: 60, location: 'Edappally salon', memberIds, ...extra,
  });
const meeting = async (cookie: string, memberIds: string[], extra: object = {}) =>
  (await meet(cookie, memberIds, extra).expect(201)).body.data as Event;
const today = todayInKolkata();
const announce = (cookie: string, extra: object = {}) =>
  send('post', '/calendar', cookie, {
    type: 'announcement', title: 'New price list', description: 'Prices change from Monday.', startDate: today, endDate: addDays(today, 2), ...extra,
  });
const announcement = async (cookie: string, extra: object = {}) =>
  (await announce(cookie, extra).expect(201)).body.data as Event;
const disk = () => ctx.app.get(Storage).disk('files') as InMemoryDisk;
const upload = (cookie: string, filename: string, buffer: Buffer) =>
  ctx.http().post(`${API}/calendar/files`).set('Origin', ORIGIN).set('Cookie', cookie).attach('file', buffer, filename);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

describe('meetings (D9, D18)', () => {
  it('admin, cluster and salon managers create them; members within scope plus their superiors', async () => {
    await meet(nisha, ['st1']).expect(403);
    const m = await meeting(anjali, ['st1']);
    expect(m).toMatchObject({ type: 'meeting', status: 'scheduled', phase: 'upcoming', location: 'Edappally salon' });
    expect(m.members?.map((p) => p.id).sort()).toEqual(['m1', 'st1']);
    await meet(anjali, ['c1', 'u_admin']).expect(201);
    expect((await meet(anjali, ['st2']).expect(403)).body.error.code).toBe('OUT_OF_SCOPE');
    await meet(anjali, ['m2']).expect(403);
    await meet(anjali, ['c2']).expect(403);
    await meet(rahul, ['m1', 'st2', 'u_admin']).expect(201);
    await meet(admin, ['c2', 'st4']).expect(201);
  });

  it('refuses a past start, a bad duration, no location, and task fields', async () => {
    await meet(anjali, ['st1'], { startsAt: inHours(-1) }).expect(400);
    await meet(anjali, ['st1'], { durationMinutes: 10 }).expect(400);
    await meet(anjali, ['st1'], { location: '  ' }).expect(400);
    await meet(anjali, ['st1'], { assigneeId: 'st1' }).expect(400);
    await meet(anjali, []).expect(400);
  });

  it('is seen by its members and admin only; members cannot change it', async () => {
    const m = await meeting(anjali, ['st1']);
    for (const cookie of [anjali, nisha, admin]) await get(`/calendar/${m.id}`, cookie).expect(200);
    for (const cookie of [rahul, fathima]) await get(`/calendar/${m.id}`, cookie).expect(404);
    const seen = (await get(`/calendar/${m.id}`, nisha).expect(200)).body.data as Event;
    expect(seen.permissions).toEqual({ canEdit: false, canDelete: false, actions: [] });
    await send('patch', `/calendar/${m.id}`, nisha, { title: 'Mine' }).expect(403);
    await send('patch', `/calendar/${m.id}`, admin, { title: 'Admin edit' }).expect(403);
    await act(admin, m, 'cancel').expect(403);
    await send('delete', `/calendar/${m.id}`, nisha).expect(403);
    const day = todayInKolkata(new Date(Date.now() + 3 * 3_600_000));
    expect(((await get(`/calendar?from=${day}&to=${day}&type=meeting`, nisha).expect(200)).body.data.items as Event[]).map((e) => e.id)).toEqual([m.id]);
  });

  it('the creator edits members and time; the trail records it; a new start must be in the future', async () => {
    const m = await meeting(anjali, ['st1']);
    const edited = (await send('patch', `/calendar/${m.id}`, anjali, { memberIds: ['c1'], durationMinutes: 90 }).expect(200)).body.data as Event;
    expect(edited.members?.map((p) => p.id).sort()).toEqual(['c1', 'm1']);
    await get(`/calendar/${m.id}`, nisha).expect(404);
    await get(`/calendar/${m.id}`, rahul).expect(200);
    expect((await history(anjali, m.id))[0]).toMatchObject({ action: 'edited', meta: { changes: { members: { added: ['c1'], removed: ['st1'] }, durationMinutes: 90 } } });
    await send('patch', `/calendar/${m.id}`, anjali, { startsAt: inHours(-2) }).expect(400);
    await send('patch', `/calendar/${m.id}`, anjali, { deadline: inHours(5) }).expect(400);
  });

  it('cancelled before it ends; an ended meeting can only be deleted', async () => {
    const m = await meeting(anjali, ['st1']);
    await act(anjali, m, 'start').expect(400);
    const cancelled = await step(anjali, m, 'cancel', { reason: 'Moved online' });
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'Moved online', phase: null });
    expect(cancelled.permissions.actions).toEqual([]);
    await send('patch', `/calendar/${m.id}`, anjali, { title: 'Again' }).expect(400);

    const ended = await meeting(anjali, ['st1']);
    await age(ended.id, '1 day');
    await ctx.db.query(`update calendar_events set starts_at = now() - interval '3 hours', ends_at = now() - interval '2 hours' where id = $1`, [ended.id]);
    const read = (await get(`/calendar/${ended.id}`, anjali).expect(200)).body.data as Event;
    expect(read).toMatchObject({ phase: 'ended', permissions: { canEdit: false, canDelete: true, actions: [] } });
    expect((await act(anjali, read, 'cancel').expect(400)).body.error.code).toBe('INVALID_TRANSITION');
    await send('patch', `/calendar/${ended.id}`, anjali, { title: 'Late' }).expect(400);
    await send('delete', `/calendar/${ended.id}`, anjali).expect(200);
  });

  it('the member picker offers the caller scope and superiors; staff are refused', async () => {
    const ids = async (cookie: string) =>
      ((await get('/calendar/people?purpose=meeting&limit=50', cookie).expect(200)).body.data as Array<{ id: string }>).map((p) => p.id);
    const offered = await ids(anjali);
    expect(offered).toEqual(expect.arrayContaining(['c1', 'm1', 'st1', 'u_admin']));
    expect(offered).not.toContain('st2');
    expect(offered).not.toContain('c2');
    await get('/calendar/people?purpose=meeting', nisha).expect(403);
  });
});

describe('announcements (D10, D18)', () => {
  it('admin to all salons; managers and clusters to their own salons only', async () => {
    await announce(nisha, { audienceSalonIds: ['s1'] }).expect(403);
    const all = await announcement(admin, { audienceAll: true });
    for (const cookie of [nisha, meera, rahul]) await get(`/calendar/${all.id}`, cookie).expect(200);

    const salon = await announcement(anjali, { audienceSalonIds: ['s1'] });
    expect(salon.audience).toMatchObject({ all: false, salons: [{ id: 's1' }] });
    for (const cookie of [nisha, rahul, admin]) await get(`/calendar/${salon.id}`, cookie).expect(200);
    for (const cookie of [fathima, meera]) await get(`/calendar/${salon.id}`, cookie).expect(404);

    await announce(anjali, { audienceSalonIds: ['s2'] }).expect(403);
    await announce(anjali, { audienceAll: true }).expect(403);
    await announce(anjali).expect(400);
    await announce(rahul, { audienceSalonIds: ['s1', 's2'] }).expect(201);
    await announce(rahul, { audienceSalonIds: ['s4'] }).expect(403);
  });

  it('are acknowledged by the people they are for; the poster and admin see who has', async () => {
    const n = await announcement(anjali, { kind: 'notice', audienceSalonIds: ['s1'], startDate: undefined, endDate: undefined });
    type Ack = NonNullable<Event['acknowledgement']>;
    const ack = async (cookie: string) => (await get(`/calendar/${n.id}`, cookie).expect(200)).body.data.acknowledgement as Ack;
    const acknowledge = (cookie: string) => send('post', `/calendar/${n.id}/acknowledge`, cookie);

    const before = await ack(anjali);
    expect(before).toMatchObject({ mine: null, canAcknowledge: false, tracking: { done: 0 } });
    const names = before.tracking!.people.map((p) => p.id);
    expect(names).toEqual(expect.arrayContaining(['st1', 'c1']));
    expect(names).not.toContain('m1');
    expect(names).not.toContain('m2');
    expect(before.tracking!.total).toBe(names.length);
    expect(await ack(nisha)).toEqual({ mine: null, canAcknowledge: true, tracking: null });

    const done = (await acknowledge(nisha).expect(200)).body.data as Event;
    expect(done.acknowledgement).toMatchObject({ canAcknowledge: false, tracking: null });
    expect(done.acknowledgement!.mine).toEqual(expect.any(String));
    await acknowledge(nisha).expect(200);
    // Once in the history, by who acknowledged.
    const trail = (await get(`/calendar/${n.id}/history`, anjali).expect(200)).body.data.items as Array<{ action: string; actor: { id: string } | null }>;
    expect(trail.filter((entry) => entry.action === 'acknowledged')).toMatchObject([{ actor: { id: 'st1' } }]);
    const acks = async (cookie: string) =>
      ((await get(`/calendar/${n.id}/history`, cookie).expect(200)).body.data.items as Array<{ action: string }>).filter((e) => e.action === 'acknowledged').length;
    expect(await acks(nisha)).toBe(1);
    expect(await acks(admin)).toBe(1);
    expect(await acks(rahul)).toBe(0);
    for (const cookie of [anjali, admin]) {
      const seen = await ack(cookie);
      expect(seen.tracking).toMatchObject({ done: 1, total: names.length });
      expect(seen.tracking!.people[0]).toMatchObject({ id: 'st1', at: expect.any(String) });
    }
    // Not for them, their own, or a task.
    await acknowledge(fathima).expect(404);
    await acknowledge(anjali).expect(403);
    await acknowledge(admin).expect(403);
    const work = await task(admin, 'm1');
    await send('post', `/calendar/${work.id}/acknowledge`, anjali).expect(400);
    expect(work.acknowledgement).toBeNull();

    // Withdrawn: no more acknowledging; the ones given stay.
    await send('post', `/calendar/${n.id}/actions`, anjali, { action: 'revoke', from: 'published' }).expect(200);
    expect(await ack(rahul)).toMatchObject({ mine: null, canAcknowledge: false });
    await acknowledge(rahul).expect(400);
    expect((await ack(anjali)).tracking!.done).toBe(1);
  });

  it('belong to Notices: without it a role neither sees nor posts them; Updates can leave them out', async () => {
    const all = await announcement(admin, { audienceAll: true });
    const work = await task(admin, 'm1');
    const types = async (cookie: string, query = '') =>
      ((await get(`/calendar${query}`, cookie).expect(200)).body.data.items as Event[]).map((e) => e.type).sort();
    expect(await types(anjali)).toEqual(['announcement', 'task']);
    expect(await types(anjali, '?except=announcement')).toEqual(['task']);
    expect(await types(anjali, `?from=${today}&to=${addDays(today, 7)}&except=announcement`)).toEqual(['task']);
    await get('/calendar?except=notice', anjali).expect(400);

    await ctx.db.query("delete from role_menus where role = 'manager' and menu = 'notices'");
    try {
      expect(await types(anjali)).toEqual(['task']);
      await get(`/calendar/${all.id}`, anjali).expect(404);
      await get(`/calendar/${work.id}`, anjali).expect(200);
      await announce(anjali, { audienceSalonIds: ['s1'] }).expect(403);
      await upload(anjali, 'a.png', PNG).expect(403);
      // Notices alone: announcements, no tasks or meetings.
      await ctx.db.query("delete from role_menus where role = 'manager' and menu = 'calendar'");
      await ctx.db.query("insert into role_menus (role, menu) values ('manager', 'notices')");
      expect(await types(anjali)).toEqual(['announcement']);
      await get(`/calendar/${work.id}`, anjali).expect(404);
      await assign(anjali, 'st1').expect(403);
      await announce(anjali, { audienceSalonIds: ['s1'] }).expect(201);
    } finally {
      await ctx.db.query("insert into role_menus (role, menu) values ('manager', 'calendar'), ('manager', 'notices') on conflict do nothing");
    }
  });

  it('refuses past starts, reversed or too-long ranges, no description, and other types\' fields', async () => {
    const to = { audienceSalonIds: ['s1'] };
    await announce(anjali, { ...to, startDate: addDays(today, -1) }).expect(400);
    await announce(anjali, { ...to, endDate: addDays(today, -1) }).expect(400);
    await announce(anjali, { ...to, endDate: addDays(today, 31) }).expect(400);
    await announce(anjali, { ...to, description: ' ' }).expect(400);
    await announce(anjali, { ...to, location: 'Hall' }).expect(400);
    await announce(anjali, { ...to, startDate: '2026-02-31' }).expect(400);
  });

  it('shows on every day it spans', async () => {
    const a = await announcement(anjali, { audienceSalonIds: ['s1'] });
    const on = async (day: string) =>
      ((await get(`/calendar?from=${day}&to=${day}`, nisha).expect(200)).body.data.items as Event[]).map((e) => e.id);
    expect(await on(today)).toEqual([a.id]);
    expect(await on(addDays(today, 2))).toEqual([a.id]);
    expect(await on(addDays(today, 3))).toEqual([]);
  });

  it('the poster or admin edits and cancels; others in the audience only read', async () => {
    const a = await announcement(rahul, { audienceSalonIds: ['s1'] });
    await send('patch', `/calendar/${a.id}`, anjali, { title: 'Mine' }).expect(403);
    const edited = (await send('patch', `/calendar/${a.id}`, admin, { title: 'New prices', endDate: addDays(today, 5) }).expect(200)).body.data as Event;
    expect(edited.title).toBe('New prices');
    const cancelled = await step(admin, edited, 'cancel');
    expect(cancelled.status).toBe('cancelled');
    await send('delete', `/calendar/${a.id}`, anjali).expect(403);
    await send('delete', `/calendar/${a.id}`, rahul).expect(200);
  });

  it('takes one uploaded image: own key only, signed link, replaced and deleted with the announcement', async () => {
    await upload(nisha, 'a.png', PNG).expect(403);
    await upload(anjali, 'a.pdf', Buffer.from('%PDF-1.7\n')).expect(415);
    await upload(anjali, 'big.png', Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)])).expect(413);
    const first = (await upload(anjali, 'prices.png', PNG).expect(201)).body.data as { key: string };
    expect(first.key).toMatch(/^calendar\/m1\/.+\.png$/);
    const mine = (await upload(rahul, 'other.png', PNG).expect(201)).body.data as { key: string };
    await announce(anjali, { audienceSalonIds: ['s1'], imageKey: mine.key }).expect(400);

    const a = await announcement(anjali, { audienceSalonIds: ['s1'], imageKey: first.key });
    expect(a.image).toMatchObject({ name: 'prices.png', contentType: 'image/png' });
    expect(a.image?.url).toContain('/api/v1/files');

    const second = (await upload(anjali, 'prices-2.png', PNG).expect(201)).body.data as { key: string };
    await send('patch', `/calendar/${a.id}`, anjali, { imageKey: second.key, removeImage: true }).expect(400);
    await send('patch', `/calendar/${a.id}`, anjali, { imageKey: second.key }).expect(200);
    expect(disk().keys()).not.toContain(first.key);
    expect(disk().keys()).toContain(second.key);
    await send('delete', `/calendar/${a.id}`, anjali).expect(200);
    expect(disk().keys()).not.toContain(second.key);
  });
});

describe('notices (announcements without dates)', () => {
  const notice = (cookie: string, extra: object = {}) =>
    send('post', '/calendar', cookie, {
      type: 'announcement', kind: 'notice', title: 'Uniform rule', description: 'Black aprons from today.', audienceSalonIds: ['s1'], ...extra,
    });

  it('is published now, shows on its publish day, and takes no dates', async () => {
    const n = (await notice(anjali).expect(201)).body.data as Event & { kind: string };
    expect(n).toMatchObject({ type: 'announcement', kind: 'notice', status: 'published', phase: null });
    expect(n.permissions).toEqual({
      canEdit: true, canDelete: false, actions: [{ action: 'revoke', label: 'Revoke notice', fields: { reason: 'optional' } }],
    });
    const on = async (day: string) =>
      ((await get(`/calendar?from=${day}&to=${day}`, nisha).expect(200)).body.data.items as Event[]).map((e) => e.id);
    expect(await on(today)).toContain(n.id);
    expect(await on(addDays(today, 1))).not.toContain(n.id);
    await get(`/calendar/${n.id}`, fathima).expect(404);

    await notice(anjali, { startDate: today, endDate: today }).expect(400);
    await notice(nisha).expect(403);
    await notice(anjali, { description: ' ' }).expect(400);
    await send('patch', `/calendar/${n.id}`, anjali, { endDate: addDays(today, 2) }).expect(400);
    expect((await history(anjali, n.id))[0]).toMatchObject({ action: 'created', toStatus: 'published' });
  });

  it('a notice badge is chosen on create, changed and cleared on edit, and is notices only', async () => {
    const badged = (await notice(anjali, { badge: 'urgent' }).expect(201)).body.data as Event;
    expect(badged.badge).toBe('urgent');
    expect(((await notice(anjali).expect(201)).body.data as Event).badge).toBeNull();
    await notice(anjali, { badge: 'party' }).expect(400);
    await announce(anjali, { audienceSalonIds: ['s1'], badge: 'urgent' }).expect(400); // a notice badge, not an event's
    const ev = (await announce(anjali, { audienceSalonIds: ['s1'], badge: 'offer' }).expect(201)).body.data as Event;
    expect(ev.badge).toBe('offer');
    const retrained = (await send('patch', `/calendar/${ev.id}`, anjali, { badge: 'training' }).expect(200)).body.data as Event;
    expect(retrained.badge).toBe('training');
    await send('patch', `/calendar/${ev.id}`, anjali, { badge: 'urgent' }).expect(400);
    const unbadged = (await send('patch', `/calendar/${ev.id}`, anjali, { badge: null }).expect(200)).body.data as Event;
    expect(unbadged.badge).toBeNull();

    const changed = (await send('patch', `/calendar/${badged.id}`, anjali, { badge: 'achievements' }).expect(200)).body.data as Event;
    expect(changed.badge).toBe('achievements');
    expect((await history(anjali, badged.id))[0]).toMatchObject({ action: 'edited', meta: { changes: { badge: ['urgent', 'achievements'] } } });
    const cleared = (await send('patch', `/calendar/${badged.id}`, anjali, { badge: null }).expect(200)).body.data as Event;
    expect(cleared.badge).toBeNull();
    await send('patch', `/calendar/${badged.id}`, anjali, { badge: 'party' }).expect(400);
  });

  it('the poster or admin edits it while published; revoke is final; only a revoked notice is deleted', async () => {
    const n = (await notice(rahul).expect(201)).body.data as Event;
    await send('patch', `/calendar/${n.id}`, anjali, { title: 'Mine' }).expect(403);
    await send('patch', `/calendar/${n.id}`, admin, { title: 'Uniform rule (updated)' }).expect(200);

    expect((await send('delete', `/calendar/${n.id}`, rahul).expect(400)).body.error.code).toBe('INVALID_TRANSITION');
    await act(anjali, n, 'revoke').expect(403);
    await act(rahul, n, 'cancel').expect(400);
    const revoked = (await send('post', `/calendar/${n.id}/actions`, rahul, { action: 'revoke', from: 'published', reason: 'Wrong salon' }).expect(200)).body.data as Event;
    expect(revoked).toMatchObject({ status: 'revoked', cancelReason: 'Wrong salon', permissions: { canEdit: false, canDelete: true, actions: [] } });
    expect((await history(rahul, n.id))[0]).toMatchObject({ action: 'revoke', fromStatus: 'published', toStatus: 'revoked', note: 'Wrong salon' });

    await send('post', `/calendar/${n.id}/actions`, rahul, { action: 'revoke', from: 'published' }).expect(409);
    await send('patch', `/calendar/${n.id}`, rahul, { title: 'Again' }).expect(400);
    await send('delete', `/calendar/${n.id}`, anjali).expect(403);
    await send('delete', `/calendar/${n.id}`, rahul).expect(200);
  });

  it('deleting a revoked notice deletes its image from storage', async () => {
    const image = (await upload(anjali, 'apron.png', PNG).expect(201)).body.data as { key: string };
    const n = (await notice(anjali, { imageKey: image.key }).expect(201)).body.data as Event;
    expect(n.image).toMatchObject({ name: 'apron.png' });
    expect(disk().keys()).toContain(image.key);
    await send('post', `/calendar/${n.id}/actions`, anjali, { action: 'revoke', from: 'published' }).expect(200);
    expect(disk().keys()).toContain(image.key);
    await send('delete', `/calendar/${n.id}`, anjali).expect(200);
    expect(disk().keys()).not.toContain(image.key);
  });

  it('a dated announcement is an event, as before', async () => {
    const a = (await announce(anjali, { audienceSalonIds: ['s1'] }).expect(201)).body.data as Event & { kind: string };
    expect(a).toMatchObject({ kind: 'event', status: 'scheduled', phase: 'live' });
    await announce(anjali, { audienceSalonIds: ['s1'], kind: 'event', startDate: undefined }).expect(400);
  });
});

type Grouped = Event & { group: { id: string; total: number; done: number; tasks: Array<{ id: string; assignee: { id: string } | null; status: string; deadline: string }> } | null };

describe('tasks for several people (a group, one task each)', () => {
  const group = (cookie: string, assigneeIds: string[], extra: object = {}) =>
    send('post', '/calendar', cookie, { type: 'task', title: 'Send the stock count', assigneeIds, deadline: inHours(48), ...extra });

  it('makes one task per person, each with its own workflow, and counts the group progress', async () => {
    const made = (await group(rahul, ['m1', 'm2', 'm1']).expect(201)).body.data as Grouped;
    expect(made.group).toMatchObject({ total: 2, done: 0 });
    expect(made.group!.tasks.map((t) => t.assignee?.id).sort((a, b) => String(a).localeCompare(String(b)))).toEqual(['m1', 'm2']);

    // Anjali (m1) sees and works only her own task; no group details for an assignee.
    const mine = (await get('/calendar', anjali).expect(200)).body.data.items as Grouped[];
    expect(mine).toHaveLength(1);
    expect(mine[0]!.group).toBeNull();
    const started = await step(anjali, mine[0]!, 'start');
    await step(anjali, started, 'submit');
    const review = (await get(`/calendar/${mine[0]!.id}`, rahul).expect(200)).body.data as Grouped;
    const done = await step(rahul, review, 'approve');
    expect((done as Grouped).group).toMatchObject({ total: 2, done: 1 });
  });

  it('refuses the whole group when one person is out of scope, and both assignee fields at once', async () => {
    await group(rahul, ['m1', 'm4']).expect(403);
    expect((await ctx.db.query('select count(*)::int as n from calendar_events')).rows[0].n).toBe(0);
    await send('post', '/calendar', rahul, { type: 'task', title: 'x', assigneeId: 'm1', assigneeIds: ['m2'], deadline: inHours(48) }).expect(400);
    await group(rahul, []).expect(400);
  });

  it('an edit reaches every task of the group that can still be edited', async () => {
    const made = (await group(rahul, ['m1', 'm2']).expect(201)).body.data as Grouped;
    const other = made.group!.tasks.find((t) => t.id !== made.id)!;
    // The other person submits for review: under review it keeps its title.
    const theirs = (await get(`/calendar/${other.id}`, rahul).expect(200)).body.data as Event;
    const cookie = theirs.assignee?.id === 'm1' ? anjali : fathima;
    await step(cookie, await step(cookie, theirs, 'start'), 'submit');
    const edited = (await send('patch', `/calendar/${made.id}`, rahul, { title: 'Send the stock count by 6 pm' }).expect(200)).body.data as Event & { skipped?: unknown };
    // The edit says whom it did not reach, and why.
    expect(edited.skipped).toEqual([{ id: other.id, name: (theirs.assignee as unknown as { name: string }).name, reason: 'on review' }]);
    expect(((await get(`/calendar/${made.id}`, rahul).expect(200)).body.data as Event).title).toBe('Send the stock count by 6 pm');
    expect(((await get(`/calendar/${other.id}`, rahul).expect(200)).body.data as Event).title).toBe('Send the stock count');

    // Back to in progress (rejected), the next edit reaches it too.
    const onReview = (await get(`/calendar/${other.id}`, rahul).expect(200)).body.data as Event;
    await step(rahul, onReview, 'reject', { note: 'Add the colour stock' });
    const all = (await send('patch', `/calendar/${made.id}`, rahul, { title: 'Send the full stock count' }).expect(200)).body.data as Event & { skipped?: unknown };
    expect(all.skipped).toBeUndefined();
    expect(((await get(`/calendar/${other.id}`, rahul).expect(200)).body.data as Event).title).toBe('Send the full stock count');
  });

  it('a single assignee is still a plain task', async () => {
    expect(((await group(rahul, ['m1']).expect(201)).body.data as Grouped).group).toBeNull();
    expect(((await assign(rahul, 'm1').expect(201)).body.data as Grouped).group).toBeNull();
  });
});

describe('give more time (the creator, one task only)', () => {
  it('moves only this task of a group, revives a failed one, and is the creator\'s alone', async () => {
    const made = (await send('post', '/calendar', rahul, { type: 'task', title: 'Send the stock count', assigneeIds: ['m1', 'm2'], deadline: inHours(2) })
      .expect(201)).body.data as Grouped;
    const other = made.group!.tasks.find((t) => t.id !== made.id)!;
    const later = inHours(30);
    const given = await step(rahul, made, 'extend', { deadline: later, note: 'Stock arrives tomorrow' });
    expect(new Date(given.endsAt).getTime()).toBe(new Date(later).getTime());
    const untouched = (await get(`/calendar/${other.id}`, rahul).expect(200)).body.data as Event;
    expect(new Date(untouched.endsAt).getTime()).toBe(new Date(made.endsAt).getTime());
    expect((await history(rahul, made.id))[0]).toMatchObject({ action: 'extend', note: 'Stock arrives tomorrow' });
    // The group lists each person's own deadline.
    const deadlines = new Map((given as Grouped).group!.tasks.map((t) => [t.id, new Date(t.deadline).getTime()]));
    expect(deadlines.get(made.id)).toBe(new Date(later).getTime());
    expect(deadlines.get(other.id)).toBe(new Date(made.endsAt).getTime());

    // Not earlier than the current deadline; not by the assignee.
    await act(rahul, given, 'extend', { deadline: inHours(3) }).expect(400);
    const theirs = (await get(`/calendar/${made.id}`, made.assignee?.id === 'm1' ? anjali : fathima).expect(200)).body.data as Event;
    expect(actions(theirs)).not.toContain('extend');
    await act(made.assignee?.id === 'm1' ? anjali : fathima, theirs, 'extend', { deadline: inHours(40) }).expect(403);

    // A failed task comes back as assigned.
    await overdue(other.id);
    const failed = (await get(`/calendar/${other.id}`, rahul).expect(200)).body.data as Event;
    expect(failed.status).toBe('failed');
    expect((await step(rahul, failed, 'extend', { deadline: inHours(24) })).status).toBe('assigned');
  });
});

describe('the Updates list (no dates): 50 cards a page', () => {
  type Page = { items: Event[]; page: number; pageSize: number; total: number; totalPages: number };
  const list = async (cookie: string, query = '') => (await get(`/calendar?${query}`, cookie).expect(200)).body.data as Page;

  it('pages by 50, latest change first; a group is one card; the filter works on the server', async () => {
    // Other tests of this file made events too: count from what is there.
    const before = (await list(anjali)).total;
    for (let i = 0; i < 51; i += 1) await task(anjali, 'st1', { title: `Task ${i}` });
    const grouped = (await send('post', '/calendar', rahul, { type: 'task', title: 'Group task', assigneeIds: ['m1', 'm2'], deadline: inHours(5) })
      .expect(201)).body.data as Grouped;

    const first = await list(anjali);
    // Anjali (m1) is also one of the group: 52 cards, the group's the latest.
    const total = before + 52;
    expect(first).toMatchObject({ page: 1, pageSize: 50, total, totalPages: Math.ceil(total / 50) });
    expect(first.items).toHaveLength(50);
    expect(first.items.slice(0, 3).map((e) => e.title)).toEqual(['Group task', 'Task 50', 'Task 49']);
    expect((await list(anjali, 'page=2')).items[0]!.title).toBe('Task 1');
    const past = await list(anjali, 'page=99');
    expect(past.items).toEqual([]);
    expect(past.total).toBe(total);

    // The creator sees the group as one card; each assignee sees their own task.
    const theirs = await list(rahul, 'type=task');
    expect(theirs.items.filter((e) => e.title === 'Group task')).toHaveLength(1);
    expect(grouped.group!.tasks.map((t) => t.id)).toContain(theirs.items.find((e) => e.title === 'Group task')!.id);
    expect((await list(fathima)).items.map((e) => e.title)).toContain('Group task');

    // The status as shown, on the server.
    const failed = first.items[1]!;
    await overdue(failed.id);
    expect((await list(anjali, 'state=failed')).items.map((e) => e.id)).toEqual([failed.id]);
    expect((await list(anjali, 'type=meeting')).items.every((e) => e.type === 'meeting')).toBe(true);
    await get('/calendar?state=sleeping', anjali).expect(400);
    await get('/calendar?page=0', anjali).expect(400);
  });
});
