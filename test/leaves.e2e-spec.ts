import { InMemoryDisk, Storage } from '@nestjs/storage';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, todayInKolkata } from '../src/common/dates.js';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

/** leave-module.md §5. */
let ctx: TestContext;
let admin: string;
let hr: string;
let cluster: string; // rahul, c1: s1–s3
let manager: string; // anjali, m1: s1
let otherManager: string; // meera, m4: s4 (c2)
let staff: string; // nisha, st1: s1

const today = todayInKolkata();
const day = (n: number) => addDays(today, n);
/** The days anyone may apply for (7 back to 30 ahead), grouped by month, in order. */
const applicableMonths = () => {
  const months = new Map<string, string[]>();
  for (let n = -7; n <= 30; n++) {
    const d = day(n);
    months.set(d.slice(0, 7), [...(months.get(d.slice(0, 7)) ?? []), d]);
  }
  return [...months.values()];
};

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx, 'admin');
  hr = await login(ctx, 'leela');
  cluster = await login(ctx, 'rahul');
  manager = await login(ctx, 'anjali');
  otherManager = await login(ctx, 'meera');
  staff = await login(ctx, 'nisha');
});
afterAll(async () => {
  await ctx?.close();
});
const ALL_TYPES = ['casual', 'sick', 'emergency', 'comp_off', 'unpaid'];
beforeEach(async () => {
  await ctx.db.query('delete from leaves');
  // The rules under test elsewhere; the policy tests turn these on themselves.
  await ctx.db.query('update leave_settings set notice_days = 0, sick_report_required = false, emergency_proof_required = false, admin_approval = false, hr_can_delete = false, casual_per_month = 0, leave_types = $1', [ALL_TYPES]);
});

const get = (path: string, cookie: string) => ctx.http().get(API + path).set('Cookie', cookie);
const post = (path: string, body: object, cookie: string) =>
  ctx.http().post(API + path).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
const leave = (over: object = {}) => ({ type: 'casual', from: day(2), to: day(3), reason: 'Family function', ...over });
const del = (path: string, cookie: string) => ctx.http().delete(API + path).set('Origin', ORIGIN).set('Cookie', cookie);
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4b40000000049454e44ae426082', 'hex');
const upload = (cookie: string) =>
  ctx.http().post(API + '/leaves/files').set('Origin', ORIGIN).set('Cookie', cookie).attach('file', png, 'certificate.png');
const apply = (cookie: string, over: object = {}) => post('/leaves', leave(over), cookie);

describe('L3 who applies', () => {
  it('cluster managers, salon managers and staff apply for themselves', async () => {
    for (const [cookie, id, salon] of [[cluster, 'c1', null], [manager, 'm1', 's1'], [staff, 'st1', 's1']] as const) {
      const made = (await apply(cookie).expect(201)).body.data;
      expect(made).toMatchObject({ person: { id }, appliedBy: { id }, status: 'pending', days: 2 });
      expect(made.salon?.id ?? null).toBe(salon);
    }
  });

  it('nobody applies for someone else', async () => {
    await apply(manager, { personId: 'st1' }).expect(400);
    await apply(cluster, { personId: 'st1' }).expect(400);
    await apply(staff, { personId: 'st2' }).expect(400);
  });

  it('admin does not apply', async () => {
    await apply(admin).expect(403);
  });
});

describe("L5 HR's own off days go straight to admin", () => {
  const sick = { type: 'sick', from: today, to: today };
  const hrOther = async () => {
    await ctx.db.query("update users set role = 'hr', salon_id = null where id = 'st1'"); // a second HR person
    return login(ctx, 'nisha');
  };
  const restore = () => ctx.db.query("update users set role = 'staff', salon_id = 's1' where id = 'st1'");

  it.each([true, false])('waits for admin with admin approval %s, and HR cannot decide it', async (adminApproval) => {
    await ctx.db.query('update leave_settings set admin_approval = $1', [adminApproval]);
    const own = (await apply(hr).expect(201)).body.data;
    expect(own).toMatchObject({ person: { id: 'h1', role: 'hr' }, salon: null, status: 'hr_approved', hrDecidedBy: null, canDecide: false, canCancel: true });
    await post(`/leaves/${own.id}/approve`, {}, hr).expect(403);
    await post(`/leaves/${own.id}/reject`, { note: 'No' }, hr).expect(403);
    for (const cookie of [cluster, manager, staff]) await get(`/leaves/${own.id}`, cookie).expect(404);
    expect((await get(`/leaves/${own.id}`, admin)).body.data.canDecide).toBe(true);
    const done = (await post(`/leaves/${own.id}/approve`, {}, admin).expect(200)).body.data;
    expect(done).toMatchObject({ status: 'approved', hrDecidedBy: null });
  });

  it('follows the same rules as everyone else', async () => {
    await ctx.db.query('update leave_settings set sick_report_required = true, casual_per_month = 1');
    const own = (await apply(hr, sick).expect(201)).body.data;
    expect(own.waitingForDocument).toBe(true);
    await apply(hr, sick).expect(409);
    await post(`/leaves/${own.id}/approve`, {}, admin).expect(400);
    const file = (await upload(hr).expect(201)).body.data;
    await post(`/leaves/${own.id}/attachment`, { attachmentKey: file.key, attachmentName: file.name }, hr).expect(200);
    await post(`/leaves/${own.id}/approve`, {}, admin).expect(200);
    await apply(hr, { from: day(31), to: day(31) }).expect(400);
    const other = (await apply(hr, { type: 'unpaid' }).expect(201)).body.data;
    await post(`/leaves/${other.id}/cancel`, {}, hr).expect(200);
  });

  it('HR never marks or deletes one, theirs or another HR person\'s', async () => {
    await ctx.db.query('update leave_settings set hr_can_delete = true');
    const own = (await apply(hr, sick).expect(201)).body.data;
    await del(`/leaves/${own.id}`, hr).expect(403);
    await post(`/leaves/${own.id}/reject`, { note: 'Needed' }, admin).expect(200);
    expect((await get(`/leaves/${own.id}`, hr)).body.data).toMatchObject({ canMarkAttendance: false, attendanceOpensOn: null });
    await post(`/leaves/${own.id}/attendance`, { mark: 'onsite' }, hr).expect(403);
    const second = await hrOther();
    try {
      const theirs = (await apply(second).expect(201)).body.data;
      expect((await get(`/leaves/${theirs.id}`, hr)).body.data.canDecide).toBe(false);
      await post(`/leaves/${theirs.id}/approve`, {}, hr).expect(403);
      await post(`/leaves/${own.id}/attendance`, { mark: 'onsite' }, second).expect(403);
      await del(`/leaves/${theirs.id}`, hr).expect(403);
    } finally {
      await restore();
    }
    await post(`/leaves/${own.id}/attendance`, { mark: 'unapproved' }, admin).expect(200);
    await del(`/leaves/${own.id}`, admin).expect(200);
  });

  it('a request still waiting for HR when its applicant becomes HR is admin\'s', async () => {
    await ctx.db.query('update leave_settings set admin_approval = true');
    const made = (await apply(staff).expect(201)).body.data;
    await hrOther();
    try {
      await post(`/leaves/${made.id}/approve`, {}, hr).expect(403);
      expect((await get(`/leaves/${made.id}`, admin)).body.data.canDecide).toBe(true);
      await post(`/leaves/${made.id}/approve`, {}, admin).expect(200);
    } finally {
      await restore();
    }
  });

  it('HR people are on the Staffs tab for HR and admin only', async () => {
    const ids = async (cookie: string, q = '') => ((await get('/leaves/people' + q, cookie).expect(200)).body.data.items as Array<{ id: string }>).map((p) => p.id);
    for (const cookie of [admin, hr]) {
      expect(await ids(cookie)).toContain('h1');
      expect(await ids(cookie, '?salonId=none')).toContain('h1');
    }
    for (const cookie of [cluster, manager]) expect(await ids(cookie)).not.toContain('h1');
    await get('/leaves/people/h1', cluster).expect(404);
    await get('/leaves/people/h1', admin).expect(200);
  });
});

describe('L8 dates', () => {
  it.each([
    ['8 days back', { from: day(-8), to: day(-8) }],
    ['31 days ahead', { from: day(31), to: day(31) }],
    ['61 days', { from: day(1), to: day(61) }],
    ['to before from', { from: day(5), to: day(4) }],
    ['a half day on a range', { half: 'first' }],
    ['an impossible date', { from: '2026-02-31', to: '2026-02-31' }],
    ['no reason for sick leave', { type: 'sick', reason: '  ' }],
    ['an unknown type', { type: 'holiday' }],
  ])('refuses %s with 400', async (_name, over) => {
    await apply(staff, over).expect(400);
  });

  it('casual leave needs no reason', async () => {
    expect((await apply(staff, { reason: '  ' }).expect(201)).body.data.reason).toBeNull();
    expect((await apply(staff, { from: day(10), to: day(10), reason: undefined }).expect(201)).body.data.reason).toBeNull();
  });

  it('takes 7 days back, 60 days long and a half day', async () => {
    await apply(staff, { from: day(-7), to: day(-7) }).expect(201);
    expect((await apply(staff, { from: day(1), to: day(1), half: 'second' }).expect(201)).body.data.days).toBe(0.5);
    expect((await apply(staff, { from: day(30), to: day(89) }).expect(201)).body.data.days).toBe(60);
  });
});

describe('L10 overlap', () => {
  it('pending or approved leave of the same person clashes; rejected and cancelled do not', async () => {
    const first = (await apply(staff).expect(201)).body.data;
    const clash = await apply(staff, { from: day(3), to: day(5) }).expect(409);
    expect(clash.body.error.details).toEqual({ from: day(2), to: day(3) });
    await post(`/leaves/${first.id}/cancel`, {}, staff).expect(200);
    const second = (await apply(staff, { from: day(3), to: day(5) }).expect(201)).body.data;
    await post(`/leaves/${second.id}/reject`, { note: 'Busy week' }, hr).expect(200);
    await apply(staff, { from: day(4), to: day(4) }).expect(201);
  });

  it('two at once: one wins', async () => {
    const results = await Promise.all([apply(staff), apply(staff)]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([201, 409]);
  });

  it('two people at one salon may overlap', async () => {
    await apply(staff).expect(201);
    await apply(manager).expect(201);
  });
});

describe('L5 L13 deciding', () => {
  it('HR approves and rejects; a reason is required to reject', async () => {
    const a = (await apply(staff).expect(201)).body.data;
    expect((await post(`/leaves/${a.id}/reject`, {}, hr).expect(400)).body.error.code).toBe('COMMENT_REQUIRED');
    const approved = (await post(`/leaves/${a.id}/approve`, { note: 'Fine' }, hr).expect(200)).body.data;
    expect(approved).toMatchObject({ status: 'approved', decidedBy: { id: 'h1' }, decisionNote: 'Fine', canDecide: false });
    expect((await post(`/leaves/${a.id}/approve`, {}, hr).expect(409)).body.error.code).toBe('CONFLICT');
  });

  it('admin decides on behalf; managers never decide', async () => {
    const a = (await apply(staff).expect(201)).body.data;
    await post(`/leaves/${a.id}/approve`, {}, manager).expect(403);
    await post(`/leaves/${a.id}/approve`, {}, cluster).expect(403);
    await post(`/leaves/${a.id}/approve`, {}, staff).expect(403);
    expect((await post(`/leaves/${a.id}/reject`, { note: 'No cover' }, admin).expect(200)).body.data.decidedBy.id).toBe('u_admin');
  });
});

describe('L12 cancelling', () => {
  it('the applicant cancels a pending one; nobody else', async () => {
    const own = (await apply(staff).expect(201)).body.data;
    await post(`/leaves/${own.id}/cancel`, {}, manager).expect(403);
    await post(`/leaves/${own.id}/cancel`, {}, hr).expect(403);
    expect((await post(`/leaves/${own.id}/cancel`, {}, staff).expect(200)).body.data.status).toBe('cancelled');
    await post(`/leaves/${own.id}/cancel`, {}, staff).expect(409);
  });

  it('nobody cancels approved leave', async () => {
    const a = (await apply(staff).expect(201)).body.data;
    await post(`/leaves/${a.id}/approve`, {}, hr).expect(200);
    expect((await get(`/leaves/${a.id}`, hr)).body.data.canCancel).toBe(false);
    await post(`/leaves/${a.id}/cancel`, {}, staff).expect(409);
    await post(`/leaves/${a.id}/cancel`, { note: 'Came back early' }, hr).expect(409);
    await post(`/leaves/${a.id}/cancel`, { note: 'Came back early' }, admin).expect(409);
  });
});

describe('casual leave per month', () => {
  it('a person applies for casual leave up to the monthly limit; rejected or cancelled frees the place', async () => {
    await ctx.db.query('update leave_settings set casual_per_month = 1');
    expect((await get('/leaves/policies', staff)).body.data.casualPerMonth).toBe(1);
    // Five days of one month, all applicable (the longest month in the window has at least 13).
    const days = applicableMonths().sort((a, b) => b.length - a.length)[0]!;
    const on = (i: number) => ({ from: days[i]!, to: days[i]! });
    const first = (await apply(staff, on(0)).expect(201)).body.data;
    const refused = await apply(staff, on(1)).expect(409);
    expect(refused.body.error.details).toMatchObject({ limit: 1, used: 1 });
    await apply(staff, { type: 'sick', ...on(2) }).expect(201); // other types are not counted
    await apply(manager, on(1)).expect(201); // per person
    await post(`/leaves/${first.id}/reject`, { note: 'Busy' }, hr).expect(200);
    const second = (await apply(staff, on(1)).expect(201)).body.data;
    await post(`/leaves/${second.id}/cancel`, {}, staff).expect(200);
    await apply(staff, on(3)).expect(201);
  });

  it('counts by the month the leave starts in', async () => {
    await ctx.db.query('update leave_settings set casual_per_month = 1');
    // The window (38 days) always spans two months; take one with two days, then the next month.
    const months = applicableMonths();
    const at = months.findIndex((m, i) => m.length >= 2 && i + 1 < months.length);
    const [a, b] = months[at]!;
    const next = months[at + 1]![0]!;
    await apply(staff, { from: a!, to: a! }).expect(201);
    await apply(staff, { from: b!, to: b! }).expect(409);
    await apply(staff, { from: next, to: next }).expect(201);
  });
});

describe('onsite or unapproved leave, after a rejection', () => {
  const mark = (id: string, value: string, cookie: string) => post(`/leaves/${id}/attendance`, { mark: value }, cookie);

  it('HR or admin marks a rejected sick or emergency leave once it has started, once', async () => {
    const started = (await apply(staff, { type: 'sick', from: day(-2), to: day(-1) }).expect(201)).body.data;
    await mark(started.id, 'unapproved', hr).expect(409); // not rejected yet
    expect((await post(`/leaves/${started.id}/reject`, { note: 'Short-staffed' }, hr).expect(200)).body.data.canMarkAttendance).toBe(true);
    expect((await get(`/leaves/${started.id}`, staff)).body.data.canMarkAttendance).toBe(false);
    await mark(started.id, 'onsite', staff).expect(403);
    await mark(started.id, 'onsite', manager).expect(403);
    await mark(started.id, 'maybe', hr).expect(400);

    const marked = (await mark(started.id, 'unapproved', hr).expect(200)).body.data;
    expect(marked).toMatchObject({ status: 'rejected', attendance: 'unapproved', attendanceBy: { id: 'h1' } });
    expect(marked.canMarkAttendance).toBe(false);
    await mark(started.id, 'onsite', admin).expect(409); // final
    await mark(started.id, 'unapproved', hr).expect(409);
    const actions = (await get(`/leaves/${started.id}/history`, staff)).body.data.items.map((i: { action: string }) => i.action);
    expect(actions).toEqual(['unapproved_leave', 'rejected', 'applied']);

    const later = (await apply(staff, { type: 'emergency', from: day(20), to: day(20) }).expect(201)).body.data;
    expect((await post(`/leaves/${later.id}/reject`, { note: 'Busy' }, hr).expect(200)).body.data).toMatchObject({ canMarkAttendance: false, attendanceOpensOn: day(20) });
    expect((await get(`/leaves/${later.id}`, staff)).body.data.attendanceOpensOn).toBeNull();
    await mark(later.id, 'unapproved', hr).expect(409); // not started yet
  });

  it('is not asked of other types', async () => {
    const casual = (await apply(staff, { from: day(-4), to: day(-4) }).expect(201)).body.data;
    expect((await post(`/leaves/${casual.id}/reject`, { note: 'No' }, hr).expect(200)).body.data).toMatchObject({ canMarkAttendance: false, attendanceOpensOn: null });
    await mark(casual.id, 'unapproved', hr).expect(409);
  });

  it('the Unapproved leave filter lists only those marked so', async () => {
    const a = (await apply(staff, { type: 'sick', from: day(-3), to: day(-3) }).expect(201)).body.data;
    const b = (await apply(staff, { type: 'emergency', from: day(-5), to: day(-5) }).expect(201)).body.data;
    for (const id of [a.id, b.id]) await post(`/leaves/${id}/reject`, { note: 'No' }, hr).expect(200);
    await mark(a.id, 'unapproved', hr).expect(200);
    await mark(b.id, 'onsite', hr).expect(200);
    const ids = (await get('/leaves?status=unapproved', hr).expect(200)).body.data.items.map((i: { id: string }) => i.id);
    expect(ids).toEqual([a.id]);
  });
});

describe('comp off', () => {
  const worked = (id: string, date: string, cookie: string) => post(`/leaves/${id}/worked-on`, { date }, cookie);

  /**
   * Days of one month for comp off: the first three before today (days worked), then two more (comp
   * offs, which may be back-dated). Some month in the window always has them.
   */
  const month = () => applicableMonths().find((d) => d.length >= 5 && d[2]! < today)!;

  it('the day worked is in the same month as the comp off', async () => {
    const d = month();
    const a = (await apply(staff, { type: 'comp_off', from: d[3]!, to: d[3]! }).expect(201)).body.data;
    const lastOfMonthBefore = addDays(`${d[3]!.slice(0, 7)}-01`, -1);
    expect((await worked(a.id, lastOfMonthBefore, staff).expect(400)).body.error.message).toMatch(/same month/);
    await worked(a.id, d[0]!, staff).expect(200);
  });

  it('needs no reason, is one day, and is approved only once the worked day is picked', async () => {
    const d = month();
    await apply(staff, { type: 'comp_off', from: d[3]!, to: d[4]! }).expect(400);
    const a = (await apply(staff, { type: 'comp_off', from: d[3]!, to: d[3]!, reason: undefined }).expect(201)).body.data;
    expect(a).toMatchObject({ reason: null, workedOn: null, waitingForWorkedDay: true });
    expect((await post(`/leaves/${a.id}/approve`, {}, hr).expect(400)).body.error.message).toMatch(/day they worked/);
    expect((await get('/leaves?status=document', hr)).body.data.items.map((i: { id: string }) => i.id)).toEqual([a.id]);

    await worked(a.id, day(1), staff).expect(400); // not in the past
    await worked(a.id, d[1]!, manager).expect(403); // only the applicant
    const picked = (await worked(a.id, d[1]!, staff).expect(200)).body.data;
    expect(picked).toMatchObject({ workedOn: d[1], waitingForWorkedDay: false });
    expect((await worked(a.id, d[0]!, staff).expect(200)).body.data.workedOn).toBe(d[0]); // may change it while waiting
    const actions = (await get(`/leaves/${a.id}/history`, staff)).body.data.items.map((i: { action: string; note: string | null }) => [i.action, i.note]);
    expect(actions).toEqual([['worked_on', d[0]], ['worked_on', d[1]], ['applied', null]]);
    expect((await post(`/leaves/${a.id}/approve`, {}, hr).expect(200)).body.data.status).toBe('approved');
    await worked(a.id, d[2]!, staff).expect(409); // decided
  });

  it('one worked day pays for one comp off; other types have no worked day', async () => {
    const d = month();
    const a = (await apply(staff, { type: 'comp_off', from: d[3]!, to: d[3]! }).expect(201)).body.data;
    const b = (await apply(staff, { type: 'comp_off', from: d[4]!, to: d[4]! }).expect(201)).body.data;
    await worked(a.id, d[2]!, staff).expect(200);
    expect((await worked(b.id, d[2]!, staff).expect(409)).body.error.message).toMatch(/already pays/);
    await post(`/leaves/${a.id}/cancel`, {}, staff).expect(200);
    await worked(b.id, d[2]!, staff).expect(200); // freed by the cancel
    const casual = (await apply(staff, { from: day(9), to: day(9) }).expect(201)).body.data;
    await worked(casual.id, d[2]!, staff).expect(409);
  });
});

describe('Staffs tab', () => {
  it('lists the people who take off days, with this month\'s totals', async () => {
    const a = (await apply(staff, { from: day(2), to: day(3) }).expect(201)).body.data;
    await post(`/leaves/${a.id}/approve`, {}, hr).expect(200);
    await apply(staff, { from: day(6), to: day(6), half: 'first' }).expect(201);

    const people = (await get('/leaves/people', hr).expect(200)).body.data;
    const roles = new Set(people.items.map((p: { role: string }) => p.role));
    expect([...roles].sort()).toEqual(['cluster', 'hr', 'manager', 'staff']); // everyone but admin
    const nisha = people.items.find((p: { id: string }) => p.id === 'st1');
    expect(nisha).toMatchObject({ name: expect.any(String), salon: { id: 's1' }, active: true });
    // This month: only the days inside it (a casual off day 2 days ahead may fall in next month).
    const inMonth = [day(2), day(3)].filter((d) => d.slice(0, 7) === today.slice(0, 7)).length;
    const waitingNow = day(6).slice(0, 7) === today.slice(0, 7) ? 1 : 0;
    expect(nisha.summary).toMatchObject({ month: today.slice(0, 7), days: inMonth, waiting: waitingNow, unapproved: 0 });
    expect(people.items.find((p: { id: string }) => p.id === 'm1').salon.id).toBe('s1'); // the salon a manager runs

    const nameOf = nisha.name as string;
    expect((await get(`/leaves/people?search=${encodeURIComponent(nameOf.slice(0, 4).toLowerCase())}`, admin)).body.data.items.map((p: { id: string }) => p.id)).toContain('st1');
    expect((await get('/leaves/people?salonId=none', hr)).body.data.items.every((p: { role: string }) => ['cluster', 'hr'].includes(p.role))).toBe(true);
    await get('/leaves/people', staff).expect(403);
  });

  it('counts unapproved leave as days off', async () => {
    const sick = (await apply(staff, { type: 'sick', from: today, to: today }).expect(201)).body.data;
    await post(`/leaves/${sick.id}/reject`, { note: 'No certificate' }, hr).expect(200);
    await post(`/leaves/${sick.id}/attendance`, { mark: 'unapproved' }, hr).expect(200);
    const nisha = (await get('/leaves/people?salonId=s1', hr)).body.data.items.find((p: { id: string }) => p.id === 'st1');
    expect(nisha.summary).toMatchObject({ days: 1, unapproved: 1, total: 1 });
  });

  it("shows one person's off days by month, newest first", async () => {
    const month = (n: number) => day(n).slice(0, 7);
    const first = (await apply(staff, { from: day(2), to: day(2) }).expect(201)).body.data;
    // A day in another month, inside the window.
    const otherDay = applicableMonths().flat().find((d) => d.slice(0, 7) !== day(2).slice(0, 7))!;
    const later = (await apply(staff, { from: otherDay, to: otherDay }).expect(201)).body.data;
    await apply(manager).expect(201);
    const one = (await get(`/leaves/people/st1?month=${month(2)}`, admin).expect(200)).body.data;
    expect(one.person).toMatchObject({ id: 'st1', summary: { month: month(2), total: 1, waiting: 1, approved: 0 } });
    expect(one.items.map((i: { id: string }) => i.id)).toEqual([first.id]);
    expect(one).toMatchObject({ page: 1, total: 1, hasMore: false });
    expect((await get(`/leaves/people/st1?month=${otherDay.slice(0, 7)}`, hr)).body.data.items.map((i: { id: string }) => i.id)).toEqual([later.id]);
    expect((await get('/leaves/people/st1?month=2020-01', hr)).body.data).toMatchObject({ items: [], total: 0, person: { summary: { total: 0, days: 0 } } });
    await get('/leaves/people/st1?month=2020-13', hr).expect(400);
    // Every month at once (the user drawer's Off days tab), newest first.
    const every = (await get('/leaves/people/st1?all=true', hr).expect(200)).body.data;
    expect(every.items.map((i: { id: string }) => i.id)).toEqual(later.from > first.from ? [later.id, first.id] : [first.id, later.id]);
    expect(every.total).toBe(2);
    await get('/leaves/people/st1?all=maybe', hr).expect(400);

    // Off days touching a range of dates (who is away today, or this week).
    const touching = async (from: string, to: string) =>
      ((await get(`/leaves?from=${from}&to=${to}`, hr).expect(200)).body.data.items as Array<{ id: string }>).map((i) => i.id);
    expect(await touching(day(2), day(2))).toContain(first.id);
    expect(await touching(day(2), day(2))).not.toContain(later.id);
    expect(await touching(day(0), day(1))).not.toContain(first.id);
    await get(`/leaves?from=${day(2)}`, hr).expect(400);
    await get('/leaves/people/nobody', hr).expect(404);
    await get('/leaves/people/st1', staff).expect(403);
  });

  it('a cluster manager sees their managers and staff, a salon manager their staff, view only', async () => {
    type Person = { id: string; role: string; salon: { id: string } | null };
    const people = async (cookie: string) => (await get('/leaves/people', cookie).expect(200)).body.data.items as Person[];
    const mine = await people(manager);
    expect(mine.map((p) => p.id)).toContain('st1');
    expect(mine.every((p) => p.role === 'staff' && p.salon?.id === 's1')).toBe(true);
    const theirs = await people(cluster);
    expect(theirs.map((p) => p.id)).toEqual(expect.arrayContaining(['m1', 'st1']));
    expect(theirs.every((p) => ['manager', 'staff'].includes(p.role) && ['s1', 's2', 's3'].includes(p.salon!.id))).toBe(true);
    expect((await people(otherManager)).map((p) => p.id)).not.toContain('st1');
    await get('/leaves/people?salonId=s4', manager).expect(403);
    await get('/leaves/people?salonId=s4', cluster).expect(403);

    const sick = (await apply(staff, { type: 'sick', from: today, to: today }).expect(201)).body.data;
    for (const cookie of [manager, cluster]) {
      const records = (await get('/leaves/people/st1', cookie).expect(200)).body.data;
      expect(records).toMatchObject({ total: 1, person: { summary: { waiting: 1 } } });
      expect(records.items[0]).toMatchObject({ id: sick.id, canDecide: false, canCancel: false, canMarkAttendance: false });
      await get(`/leaves/${sick.id}/history`, cookie).expect(200);
      await post(`/leaves/${sick.id}/approve`, {}, cookie).expect(403);
      await post(`/leaves/${sick.id}/reject`, { note: 'No' }, cookie).expect(403);
      await del(`/leaves/${sick.id}`, cookie).expect(403);
    }
    // Once HR decides, they see the update.
    await post(`/leaves/${sick.id}/approve`, {}, hr).expect(200);
    expect((await get('/leaves/people/st1', manager)).body.data.items[0].status).toBe('approved');

    await get('/leaves/people/m1', manager).expect(404); // not their staff
    await get('/leaves/people/m4', cluster).expect(404); // another cluster
    await get('/leaves/people/c1', cluster).expect(404);
    await get('/leaves/people/st1', otherManager).expect(404);
  });

  it("a manager sees only their salon's records of someone who moved there", async () => {
    await apply(staff, { from: today, to: today }).expect(201);
    await ctx.db.query("update leaves set salon_id = 's4' where person_id = 'st1'");
    expect((await get('/leaves/people/st1', manager)).body.data).toMatchObject({ total: 0, items: [], person: { summary: { total: 0 } } });
    expect((await get('/leaves/people/st1', hr)).body.data.total).toBe(1);
  });
});

describe('deleting', () => {
  it('only admin deletes an application, with its history and file', async () => {
    const file = (await upload(staff).expect(201)).body.data;
    const a = (await apply(staff, { type: 'sick' }).expect(201)).body.data;
    await post(`/leaves/${a.id}/attachment`, { attachmentKey: file.key }, staff).expect(200);
    await post(`/leaves/${a.id}/approve`, {}, hr).expect(200);
    for (const who of [staff, manager, cluster, hr]) await del(`/leaves/${a.id}`, who).expect(403);
    await del(`/leaves/${a.id}`, admin).expect(200);
    await get(`/leaves/${a.id}`, admin).expect(404);
    expect((await ctx.db.query('select count(*)::int as n from leave_activity_log where leave_id = $1', [a.id])).rows[0].n).toBe(0);
    await del(`/leaves/${a.id}`, admin).expect(404);
  });

  it('HR deletes only when the policy allows it', async () => {
    const a = (await apply(staff).expect(201)).body.data;
    await del(`/leaves/${a.id}`, hr).expect(403);
    await ctx.db.query('update leave_settings set hr_can_delete = true');
    expect((await get('/leaves/policies', staff)).body.data.hrCanDelete).toBe(true);
    await del(`/leaves/${a.id}`, staff).expect(403);
    await del(`/leaves/${a.id}`, hr).expect(200);
    await get(`/leaves/${a.id}`, hr).expect(404);
  });
});

describe('the cancel window', () => {
  it('the applicant cancels only within 15 minutes of sending', async () => {
    const a = (await apply(staff).expect(201)).body.data;
    expect(a.canCancel).toBe(true);
    expect(new Date(a.cancellableUntil).getTime() - new Date(a.createdAt).getTime()).toBe(15 * 60_000);
    await ctx.db.query("update leaves set created_at = now() - interval '16 minutes' where id = $1", [a.id]);
    expect((await get(`/leaves/${a.id}`, staff)).body.data.canCancel).toBe(false);
    expect((await post(`/leaves/${a.id}/cancel`, {}, staff).expect(409)).body.error.code).toBe('RECORD_LOCKED');
  });
});

describe('L6 who sees what', () => {
  it('each role sees exactly its view', async () => {
    const st = (await apply(staff).expect(201)).body.data; // s1 staff
    const m1 = (await apply(manager).expect(201)).body.data; // s1 manager
    const m4 = (await apply(otherManager).expect(201)).body.data; // s4 manager, other cluster
    const c1 = (await apply(cluster).expect(201)).body.data; // cluster manager
    const ids = async (cookie: string) =>
      ((await get('/leaves', cookie).expect(200)).body.data.items as Array<{ id: string }>).map((x) => x.id).sort((a, b) => a.localeCompare(b));
    expect(await ids(hr)).toEqual([st.id, m1.id, m4.id, c1.id].sort((a, b) => a.localeCompare(b)));
    expect(await ids(admin)).toEqual([st.id, m1.id, m4.id, c1.id].sort((a, b) => a.localeCompare(b)));
    expect(await ids(cluster)).toEqual([st.id, m1.id, c1.id].sort((a, b) => a.localeCompare(b)));
    expect(await ids(manager)).toEqual([st.id, m1.id].sort((a, b) => a.localeCompare(b)));
    expect(await ids(otherManager)).toEqual([m4.id]);
    expect(await ids(staff)).toEqual([st.id]);
    await get(`/leaves/${m4.id}`, manager).expect(404);
    await get(`/leaves/${m1.id}`, staff).expect(404);
    await post(`/leaves/${m4.id}/cancel`, {}, manager).expect(404);
    await get('/leaves?salonId=s4', manager).expect(403);
  });

  it('filters by status, salon and mine', async () => {
    const a = (await apply(staff).expect(201)).body.data;
    await apply(cluster).expect(201);
    await post(`/leaves/${a.id}/approve`, {}, hr).expect(200);
    const pending = (await get('/leaves?status=pending', hr).expect(200)).body.data;
    expect(pending.items).toHaveLength(1);
    expect(pending).not.toHaveProperty('counts');
    expect((await get('/leaves?salonId=none', hr)).body.data.items.map((x: { person: { id: string } }) => x.person.id)).toEqual(['c1']);
    expect((await get('/leaves?salonId=s1', hr)).body.data.items).toHaveLength(1);
    expect((await get('/leaves?mine=true', cluster)).body.data.items).toHaveLength(1);
    expect((await get(`/leaves?month=${day(2).slice(0, 7)}`, hr)).body.data.items.length).toBeGreaterThanOrEqual(1);
    expect((await get('/leaves?month=2020-01', hr)).body.data.items).toHaveLength(0);
    await get('/leaves?month=2020-13', hr).expect(400);
    expect((await get('/leaves?mine=false', cluster)).body.data.items.map((x: { person: { id: string } }) => x.person.id)).toEqual(['st1']);
  });

  it('has no calendar endpoint any more', async () => {
    await get(`/leaves/calendar?from=${today}&to=${day(30)}`, hr).expect(404);
  });

});

describe('L19 history', () => {
  it('records each change with its actor and note', async () => {
    const a = (await apply(staff).expect(201)).body.data;
    await post(`/leaves/${a.id}/reject`, { note: 'Short staffed' }, hr).expect(200);
    const items = (await get(`/leaves/${a.id}/history`, staff).expect(200)).body.data.items;
    expect(items.map((i: { action: string; actor: string; note: string | null }) => [i.action, i.actor, i.note])).toEqual([
      ['rejected', 'Leela Varghese', 'Short staffed'],
      ['applied', 'Nisha Babu', null],
    ]);
  });
});

describe('L17 the Leaves menu', () => {
  it('turned off, the role cannot use Leaves', async () => {
    await ctx.db.query("delete from role_menus where role = 'staff' and menu = 'leaves'");
    try {
      await get('/leaves', staff).expect(403);
      await apply(staff).expect(403);
    } finally {
      await ctx.db.query("insert into role_menus (role, menu) values ('staff', 'leaves') on conflict do nothing");
    }
  });
});

describe('leave policies', () => {
  const policies = (cookie: string) => get('/leaves/policies', cookie);
  const save = (body: object, cookie: string) =>
    ctx.http().patch(API + '/leaves/policies').set('Origin', ORIGIN).set('Cookie', cookie).send(body);
  const settings = (over: object = {}) => ({ noticeDays: 3, sickReportRequired: true, emergencyProofRequired: false, adminApproval: false, hrCanDelete: false, casualPerMonth: 0, leaveTypes: ALL_TYPES, ...over });

  it('everyone reads them; only admin saves', async () => {
    const seen = (await policies(staff).expect(200)).body.data;
    expect(seen).toMatchObject({ noticeExempt: ['sick', 'emergency'], leaveTypes: ALL_TYPES });
    expect(seen).not.toHaveProperty('policies');
    await policies(hr).expect(200);
    await save(settings(), hr).expect(403);
    await save(settings(), manager).expect(403);
    const saved = (await save(settings({ leaveTypes: ['sick', 'casual'] }), admin).expect(200)).body.data;
    expect(saved).toMatchObject({ noticeDays: 3, sickReportRequired: true, leaveTypes: ['casual', 'sick'] });
  });

  it.each([
    ['no leave types', { leaveTypes: [] }],
    ['an unknown type', { leaveTypes: ['holiday'] }],
    ['61 days notice', { noticeDays: 61 }],
    ['written policies (no longer a field)', { policies: [{ title: 'x', text: 'y' }] }],
  ])('refuses %s', async (_name, over) => {
    await save(settings(over), admin).expect(400);
  });

  it('a type that is switched off cannot be applied for', async () => {
    await save(settings({ noticeDays: 0, leaveTypes: ['sick'] }), admin).expect(200);
    await apply(staff, { type: 'casual' }).expect(400);
    await apply(staff, { type: 'sick' }).expect(201);
  });

  it('prior notice applies to planned leave, not to sick or emergency', async () => {
    await save(settings({ noticeDays: 3 }), admin).expect(200);
    expect((await apply(staff, { from: day(2), to: day(2) }).expect(400)).body.error.message).toMatch(/at least 3 days/);
    await apply(staff, { from: day(3), to: day(3) }).expect(201);
    await apply(staff, { type: 'sick', from: day(0), to: day(0) }).expect(201);
    await apply(staff, { type: 'emergency', from: day(1), to: day(1) }).expect(201);
  });

  it('sick leave is approved only with a medical report, which the applicant can add later', async () => {
    await save(settings({ noticeDays: 0 }), admin).expect(200);
    const sick = (await apply(staff, { type: 'sick' }).expect(201)).body.data;
    expect((await post(`/leaves/${sick.id}/approve`, {}, hr).expect(400)).body.error.message).toMatch(/medical certificate/);
    await post(`/leaves/${sick.id}/reject`, { note: 'No report' }, hr).expect(200);

    const again = (await apply(staff, { type: 'sick', from: day(5), to: day(5) }).expect(201)).body.data;
    const file = (await upload(staff).expect(201)).body.data;
    await post(`/leaves/${again.id}/attachment`, { attachmentKey: file.key }, manager).expect(403);
    const mine = (await upload(manager).expect(201)).body.data;
    await post(`/leaves/${again.id}/attachment`, { attachmentKey: mine.key }, staff).expect(400);
    const attached = (await post(`/leaves/${again.id}/attachment`, { attachmentKey: file.key }, staff).expect(200)).body.data;
    expect(attached.attachment).toEqual({ name: 'certificate.png', size: expect.any(Number), contentType: 'image/png' }); // no link that can go stale
    // Replacing the file removes the old one from storage.
    const disk = ctx.app.get(Storage).disk('files') as InMemoryDisk;
    const second = (await upload(staff).expect(201)).body.data;
    await post(`/leaves/${again.id}/attachment`, { attachmentKey: second.key }, staff).expect(200);
    expect(disk.keys()).toContain(second.key);
    expect(disk.keys()).not.toContain(file.key);
    // Download: a fresh link each time, for anyone who can see the leave.
    expect((await get(`/leaves/${again.id}/file`, hr).expect(200)).body.data.url).toEqual(expect.any(String));
    await get(`/leaves/${again.id}/file`, staff).expect(200);
    await get(`/leaves/${again.id}/file`, otherManager).expect(404);
    await post(`/leaves/${again.id}/approve`, {}, hr).expect(200);
    await post(`/leaves/${again.id}/attachment`, { attachmentKey: second.key }, staff).expect(409);
    const history = (await get(`/leaves/${again.id}/history`, staff)).body.data.items.map((i: { action: string }) => i.action);
    expect(history).toEqual(['approved', 'attached', 'attached', 'applied']);
  });

  it('a mandatory document blocks approval by HR (both approval settings) and admin, never rejecting', async () => {
    await ctx.db.query('update leave_settings set sick_report_required = true, emergency_proof_required = true, admin_approval = true');
    const sick = (await apply(staff, { type: 'sick', from: day(6), to: day(6) }).expect(201)).body.data;
    expect((await post(`/leaves/${sick.id}/approve`, {}, hr).expect(400)).body.error.message).toMatch(/medical certificate/);
    expect((await get(`/leaves/${sick.id}`, hr)).body.data).toMatchObject({ status: 'pending', waitingForDocument: true });
    const ids = async (status: string) => (await get(`/leaves?status=${status}`, hr)).body.data.items.map((i: { id: string }) => i.id);
    expect(await ids('document')).toEqual([sick.id]);
    expect(await ids('pending')).not.toContain(sick.id);
    expect((await apply(staff, { type: 'casual', from: day(8), to: day(8) }).expect(201)).body.data.waitingForDocument).toBe(false);
    const emergency = (await apply(manager, { type: 'emergency', from: day(6), to: day(6) }).expect(201)).body.data;
    expect((await post(`/leaves/${emergency.id}/approve`, {}, hr).expect(400)).body.error.message).toMatch(/proof/);
    await post(`/leaves/${emergency.id}/reject`, { note: 'No proof' }, hr).expect(200);

    // HR only: admin may decide directly, and is held to the same rule.
    await ctx.db.query('update leave_settings set admin_approval = false');
    expect((await post(`/leaves/${sick.id}/approve`, {}, admin).expect(400)).body.error.message).toMatch(/medical certificate/);
    const file = (await upload(staff).expect(201)).body.data;
    await post(`/leaves/${sick.id}/attachment`, { attachmentKey: file.key }, staff).expect(200);
    expect((await get('/leaves', staff)).body.data.items.find((i: { id: string }) => i.id === sick.id).waitingForDocument).toBe(false);
    expect((await post(`/leaves/${sick.id}/approve`, {}, admin).expect(200)).body.data.status).toBe('approved');
  });

  it('emergency leave needs proof only when admin makes it mandatory', async () => {
    await save(settings({ noticeDays: 0 }), admin).expect(200);
    const optional = (await apply(staff, { type: 'emergency' }).expect(201)).body.data;
    await post(`/leaves/${optional.id}/approve`, {}, hr).expect(200);
    expect((await policies(staff)).body.data.emergencyProofRequired).toBe(false);

    await save(settings({ noticeDays: 0, emergencyProofRequired: true }), admin).expect(200);
    const mandatory = (await apply(staff, { type: 'emergency', from: day(5), to: day(5) }).expect(201)).body.data;
    expect((await post(`/leaves/${mandatory.id}/approve`, {}, hr).expect(400)).body.error.message).toMatch(/proof/);
    const file = (await upload(staff).expect(201)).body.data;
    await post(`/leaves/${mandatory.id}/attachment`, { attachmentKey: file.key }, staff).expect(200);
    await post(`/leaves/${mandatory.id}/approve`, {}, hr).expect(200);
  });

  it('with admin approval on: HR first, then admin; HR rejecting is final', async () => {
    await save(settings({ noticeDays: 0, adminApproval: true }), admin).expect(200);
    const a = (await apply(staff).expect(201)).body.data;
    expect((await post(`/leaves/${a.id}/approve`, {}, admin).expect(409)).body.error.message).toMatch(/waiting for HR/);
    const hrDone = (await post(`/leaves/${a.id}/approve`, { note: 'Cover arranged' }, hr).expect(200)).body.data;
    expect(hrDone).toMatchObject({ status: 'hr_approved', hrDecidedBy: { id: 'h1' }, hrNote: 'Cover arranged', decidedBy: null, canDecide: false });
    await post(`/leaves/${a.id}/approve`, {}, hr).expect(409);
    expect((await get(`/leaves/${a.id}`, admin)).body.data.canDecide).toBe(true);
    const done = (await post(`/leaves/${a.id}/approve`, { note: 'OK' }, admin).expect(200)).body.data;
    expect(done).toMatchObject({ status: 'approved', decidedBy: { id: 'u_admin' }, hrDecidedBy: { id: 'h1' } });
    const actions = (await get(`/leaves/${a.id}/history`, staff)).body.data.items.map((i: { action: string; actorRole: string }) => [i.action, i.actorRole]);
    expect(actions).toEqual([['approved', 'admin'], ['hr_approved', 'hr'], ['applied', 'staff']]);

    // Waiting for admin still blocks the dates, and the applicant may still cancel.
    const b = (await apply(staff, { from: day(20), to: day(20) }).expect(201)).body.data;
    await post(`/leaves/${b.id}/approve`, {}, hr).expect(200);
    await apply(staff, { from: day(20), to: day(20) }).expect(409);
    await post(`/leaves/${b.id}/cancel`, {}, staff).expect(200);

    const c = (await apply(staff, { from: day(30), to: day(30) }).expect(201)).body.data;
    await post(`/leaves/${c.id}/reject`, { note: 'Busy' }, hr).expect(200);
    await post(`/leaves/${c.id}/approve`, {}, admin).expect(409);
  });

  it('an application takes no attachment; it is submitted later as its own step', async () => {
    const file = (await upload(staff).expect(201)).body.data;
    await apply(staff, { type: 'sick', attachmentKey: file.key }).expect(400);
    const a = (await apply(staff, { type: 'sick' }).expect(201)).body.data;
    expect(a).not.toHaveProperty('facts');
    await post(`/leaves/${a.id}/attachment`, { attachmentKey: file.key, attachmentName: 'cert.png' }, staff).expect(200);
    const actions = (await get(`/leaves/${a.id}/history`, staff)).body.data.items.map((i: { action: string; note: string | null }) => [i.action, i.note]);
    expect(actions).toEqual([['attached', 'cert.png'], ['applied', null]]);
  });
});
