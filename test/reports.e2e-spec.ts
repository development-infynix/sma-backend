import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryDisk, Storage } from '@nestjs/storage';
import { addDays, todayInKolkata } from '../src/common/dates.js';
import { API, createTestContext, login, ORIGIN, type TestContext } from './harness.js';

type Report = {
  id: string;
  date: string;
  reports: string[];
  createdBy: string;
  createdByName: string;
  salonId: string | null;
  submittedAt: string;
  editedAt: string | null;
  late: boolean;
  editable: boolean;
  deletable: boolean;
  attachment: { type: string; url: string } | null;
  chain: Array<{
    level: string;
    position: number;
    skipped: boolean;
    approvedAt: string | null;
    approvedBy: string | null;
  }>;
};

let ctx: TestContext;
let admin: string;
let rahul: string; // cluster c1: s1, s2, s3
let anjali: string; // manager of s1
let fathima: string; // manager of s2
let meera: string; // manager of s4 (cluster c2)
let nisha: string; // staff of s1
const today = todayInKolkata();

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
  await ctx.db.query('delete from reports');
  await ctx.db.query('delete from checklist_days_off');
  await ctx.db.query("update settings set value = '' where key = 'report_due_time'");
  await ctx.db.query("update settings set value = 'false' where key = 'report_disable_late_submission'");
  await ctx.db.query("update salons set manager_id = 'm1' where id = 's1'");
  await ctx.db.query("update settings set value = 'manager,cluster,admin' where key = 'report_chain_staff'");
  await ctx.db.query("update settings set value = 'cluster,admin' where key = 'report_chain_manager'");
  await ctx.db.query("update settings set value = 'admin' where key = 'report_chain_cluster'");
  await ctx.db.query("update settings set value = 'true' where key = 'report_approvals_enabled'");
});

const get = (path: string, cookie: string) => ctx.http().get(API + path).set('Cookie', cookie);
const send = (method: 'post' | 'patch' | 'delete', path: string, cookie: string, body: object = {}) =>
  ctx.http()[method](API + path).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
const file = (cookie: string, body: object = { reports: ['Opened the salon', 'Restocked the shelves'] }) =>
  send('post', '/reports', cookie, body);
const filed = async (cookie: string) => (await file(cookie).expect(201)).body.data as Report;
const listIds = async (cookie: string, query = '') =>
  ((await get(`/reports${query}`, cookie).expect(200)).body.data.items as Report[]).map((report) => report.id);
const dueTimeBeforeNow = () => {
  const past = new Date(Date.now() - 2 * 60_000);
  if (todayInKolkata(past) !== today) return '00:00';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(past);
};
/** Moves a report's submission back, so its edit window has passed. */
const age = (id: string, minutes: number) =>
  ctx.db.query(`update reports set submitted_at = now() - make_interval(mins => $2) where id = $1`, [id, minutes]);

describe('filing', () => {
  it("files today's report once; a second one the same day is 409", async () => {
    const report = await filed(nisha);
    expect(report).toMatchObject({
      date: today,
      reports: ['Opened the salon', 'Restocked the shelves'],
      createdBy: 'st1',
      salonId: 's1',
      editedAt: null,
      late: false,
      editable: true,
      deletable: true,
      attachment: null,
    });
    const again = await file(nisha).expect(409);
    expect(again.body.error).toMatchObject({ code: 'CONFLICT', message: "You have already filed today's report." });
  });

  it('a cluster manager files with no salon; admin files none (403)', async () => {
    expect((await filed(rahul)).salonId).toBeNull();
    await file(admin).expect(403);
  });

  it('trims works and refuses empty, too few, too many or unknown fields (400)', async () => {
    expect((await file(nisha, { reports: ['  Swept the floor  '] }).expect(201)).body.data.reports).toEqual(['Swept the floor']);
    await ctx.db.query('delete from reports');
    await file(nisha, { reports: ['   '] }).expect(400);
    await file(nisha, { reports: [] }).expect(400);
    await file(nisha, { reports: Array.from({ length: 101 }, (_, i) => `Work ${i}`) }).expect(400);
    await file(nisha, { reports: ['x'.repeat(5001)] }).expect(400);
    const dated = await file(nisha, { reports: ['Fine'], date: today }).expect(201);
    expect(dated.body.data).toMatchObject({ date: today, reports: ['Fine'] });
    await ctx.db.query('delete from reports');
    await file(nisha, { reports: ['Future'], date: addDays(today, 1) }).expect(400);
    await file(nisha, { reports: ['Backdated'], date: addDays(today, -1) }).expect(400);
  });

  it('takes one link; a bad link, or a link without mode url, is 400', async () => {
    const report = (await file(nisha, { reports: ['Shared the price list'], attachmentMode: 'url', attachmentUrl: 'https://example.com/list' }).expect(201))
      .body.data as Report;
    expect(report.attachment).toEqual({ type: 'url', url: 'https://example.com/list' });
    await ctx.db.query('delete from reports');
    await file(nisha, { reports: ['x'], attachmentMode: 'url', attachmentUrl: 'not a link' }).expect(400);
    await file(nisha, { reports: ['x'], attachmentMode: 'url', attachmentUrl: 'ftp://example.com/a' }).expect(400);
    await file(nisha, { reports: ['x'], attachmentUrl: 'https://example.com' }).expect(400);
    await file(nisha, { reports: ['x'], attachmentMode: 'keep' }).expect(400);
  });

  it('a day off (the shared checklist days off) has no report', async () => {
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    await ctx.db.query("insert into checklist_days_off (from_date, days) values ('2000-01-01', $1)", [String(weekday)]);
    const res = await file(nisha).expect(400);
    expect(res.body.error.message).toBe('Today is a day off: there is no report today.');
    expect((await get('/reports/settings', nisha).expect(200)).body.data.todayIsOffDay).toBe(true);
  });

  it('is late after the due time', async () => {
    await ctx.db.query("update settings set value = $1 where key = 'report_due_time'", [dueTimeBeforeNow()]);
    expect((await filed(nisha)).late).toBe(true);
    await ctx.db.query("update settings set value = '' where key = 'report_due_time'");
    expect((await get('/reports', nisha).expect(200)).body.data.items[0].late).toBe(false);
  });

  it('keeps late filing available by default, then rejects new reports when disabled without changing existing reports', async () => {
    await ctx.db.query("update settings set value = $1 where key = 'report_due_time'", [dueTimeBeforeNow()]);
    const lateReport = await filed(nisha);
    expect(lateReport.late).toBe(true);

    await send('patch', '/reports/settings', admin, { disableLateSubmission: true }).expect(200);
    const edited = (await send('patch', `/reports/${lateReport.id}`, nisha, { reports: ['Edited after cutoff'] }).expect(200)).body.data as Report;
    expect(edited).toMatchObject({ late: true, reports: ['Edited after cutoff'] });

    const rejected = await file(anjali).expect(400);
    expect(rejected.body.error.message).toBe('The report submission deadline has passed.');
    expect(await listIds(anjali)).toEqual([lateReport.id]);
  });
});

describe('who sees whose reports (down the chain)', () => {
  it('staff: own only; their salon manager, cluster manager and admin see them; others do not', async () => {
    const staffReport = await filed(nisha);
    const managerReport = await filed(anjali);
    expect(await listIds(nisha)).toEqual([staffReport.id]);
    await get(`/reports/${managerReport.id}`, nisha).expect(404);
    expect((await listIds(anjali)).sort()).toEqual([staffReport.id, managerReport.id].sort());
    expect((await listIds(rahul)).sort()).toEqual([staffReport.id, managerReport.id].sort());
    expect((await listIds(admin)).sort()).toEqual([staffReport.id, managerReport.id].sort());
    expect(await listIds(fathima)).toEqual([]);
    expect(await listIds(meera)).toEqual([]);
    await get(`/reports/${staffReport.id}`, fathima).expect(404);
    await get(`/reports/${staffReport.id}`, meera).expect(404);
    await get(`/reports/${managerReport.id}`, nisha).expect(404);
  });

  it("a salon manager does not see another salon manager's or their cluster manager's report", async () => {
    const fathimaReport = await filed(fathima);
    const rahulReport = await filed(rahul);
    const nishaReport = await filed(nisha);
    expect(await listIds(anjali)).toEqual([nishaReport.id]);
    expect((await listIds(rahul)).sort()).toEqual([fathimaReport.id, rahulReport.id, nishaReport.id].sort());
    expect(await listIds(rahul, '?salonId=s2')).toEqual([fathimaReport.id]);
    expect((await listIds(admin, `?userId=c1`))).toEqual([rahulReport.id]);
  });

  it('filters and pages; bad filters are 400, never 500', async () => {
    await filed(nisha);
    const page = (await get(`/reports?date=${today}&page=1&limit=1`, admin).expect(200)).body.data;
    expect(page).toMatchObject({ total: 1, page: 1, limit: 1 });
    expect((await get(`/reports?date=${addDays(today, -1)}`, admin).expect(200)).body.data.items).toEqual([]);
    await get('/reports?date=2026-02-31', admin).expect(400);
    await get('/reports?page=0', admin).expect(400);
    await get('/reports?limit=101', admin).expect(400);
    await get('/reports?userId=a%20b', admin).expect(400);
  });
});

describe('editing and deleting: author permissions', () => {
  it('the author edits inside the window; edited is stamped only when the content changes', async () => {
    const report = await filed(nisha);
    const same = (await send('patch', `/reports/${report.id}`, nisha, { date: today, reports: report.reports }).expect(200)).body.data as Report;
    expect(same.editedAt).toBeNull();
    await send('patch', `/reports/${report.id}`, nisha, { date: addDays(today, 1), reports: ['Future'] }).expect(400);
    const edited = (await send('patch', `/reports/${report.id}`, nisha, { date: today, reports: ['Opened the salon'], attachmentMode: 'url', attachmentUrl: 'https://example.com/x' }).expect(200))
      .body.data as Report;
    expect(edited.reports).toEqual(['Opened the salon']);
    expect(edited.editedAt).not.toBeNull();
    expect(edited.attachment).toEqual({ type: 'url', url: 'https://example.com/x' });
    // keep (the default on edit) leaves the link as it is.
    expect(((await send('patch', `/reports/${report.id}`, nisha, { reports: ['Again'] }).expect(200)).body.data as Report).attachment).toEqual({
      type: 'url',
      url: 'https://example.com/x',
    });
  });

  it('nobody else edits or deletes it, admin included', async () => {
    const report = await filed(nisha);
    expect((await send('patch', `/reports/${report.id}`, anjali, { reports: ['x'] }).expect(403)).body.error.code).toBe('FORBIDDEN');
    await send('delete', `/reports/${report.id}`, anjali).expect(403);
    await send('patch', `/reports/${report.id}`, admin, { reports: ['x'] }).expect(403);
    await send('delete', `/reports/${report.id}`, admin).expect(403);
    await send('patch', `/reports/${report.id}`, fathima, { reports: ['x'] }).expect(404);
  });

  it('locks edits and deletion after 15 minutes using the database clock', async () => {
    const report = await filed(nisha);
    await age(report.id, 16);
    const res = await send('patch', `/reports/${report.id}`, nisha, { reports: ['x'] }).expect(409);
    expect(res.body.error).toMatchObject({ code: 'RECORD_LOCKED', message: 'A report can be changed only within 15 minutes of submitting it.' });
    expect((await get(`/reports/${report.id}`, nisha).expect(200)).body.data).toMatchObject({
      editable: false,
      deletable: false,
    });
    await send('delete', `/reports/${report.id}`, nisha).expect(409);
  });

  it('allows editing just before the cutoff and locks it at 15 minutes using the database clock', async () => {
    const report = await filed(nisha);
    await ctx.db.query(
      `update reports set submitted_at = clock_timestamp() - interval '14 minutes 59 seconds' where id = $1`,
      [report.id],
    );
    const inside = (await send('patch', `/reports/${report.id}`, nisha, { reports: ['Still editable'] }).expect(200)).body.data as Report;
    expect(inside).toMatchObject({ reports: ['Still editable'], editable: true, deletable: true });

    await ctx.db.query(
      `update reports set submitted_at = clock_timestamp() - interval '15 minutes' where id = $1`,
      [report.id],
    );
    await send('patch', `/reports/${report.id}`, nisha, { reports: ['Too late'] }).expect(409);
    await send('delete', `/reports/${report.id}`, nisha).expect(409);
    expect((await get(`/reports/${report.id}`, nisha).expect(200)).body.data).toMatchObject({
      editable: false,
      deletable: false,
    });
  });

  it('allows deletion just before 15 minutes and rejects it at and after expiry', async () => {
    let report = await filed(nisha);
    await ctx.db.query(
      `update reports set submitted_at = clock_timestamp() - interval '14 minutes 59 seconds' where id = $1`,
      [report.id],
    );
    expect((await get(`/reports/${report.id}`, nisha).expect(200)).body.data).toMatchObject({
      editable: true,
      deletable: true,
    });
    await send('delete', `/reports/${report.id}`, nisha).expect(200);

    report = await filed(nisha);
    await ctx.db.query(
      `update reports set submitted_at = clock_timestamp() - interval '15 minutes' where id = $1`,
      [report.id],
    );
    expect((await get(`/reports/${report.id}`, nisha).expect(200)).body.data).toMatchObject({
      editable: false,
      deletable: false,
    });
    await send('delete', `/reports/${report.id}`, nisha).expect(409);

    await age(report.id, 16);
    await send('delete', `/reports/${report.id}`, nisha).expect(409);
  });

  it('the author deletes inside the window', async () => {
    const report = await filed(nisha);
    await send('delete', `/reports/${report.id}`, nisha).expect(200);
    await get(`/reports/${report.id}`, nisha).expect(404);
    await filed(nisha); // and can file again today
  });
});

describe('settings', () => {
  it('everyone reads them; admin sets the due time and the shared days off (from tomorrow)', async () => {
    const read = (await get('/reports/settings', nisha).expect(200)).body.data;
    expect(read).toMatchObject({ approvalsEnabled: true, dueTime: null, disableLateSubmission: false, daysOff: [], today, todayIsOffDay: false, submittedToday: false, editWindowMinutes: 15 });
    await send('patch', '/reports/settings', nisha, { dueTime: '18:00', disableLateSubmission: true }).expect(403);
    const saved = (await send('patch', '/reports/settings', admin, {
      approvalsEnabled: false,
      dueTime: '18:00',
      disableLateSubmission: true,
      daysOff: [0],
    }).expect(200)).body.data;
    expect(saved).toMatchObject({ approvalsEnabled: false, dueTime: '18:00', disableLateSubmission: true, daysOff: [0] });
    expect((await get('/reports/settings', nisha).expect(200)).body.data).toMatchObject({
      approvalsEnabled: false,
      disableLateSubmission: true,
    });
    // The same list as the checklist Config tab.
    expect((await get('/checklists/config', admin).expect(200)).body.data.exemptDays).toEqual([0]);
    const rows = await ctx.db.query('select from_date::text as d from checklist_days_off');
    expect(rows.rows.map((row) => row.d)).toEqual([addDays(today, 1)]);
    await send('patch', '/reports/settings', admin, { dueTime: '25:00' }).expect(400);
  });
});

describe('people filter', () => {
  it('lists only people the caller can see; staff are refused', async () => {
    const names = async (cookie: string, query = '') =>
      ((await get(`/reports/people${query}`, cookie).expect(200)).body.data as Array<{ id: string }>).map((person) => person.id).sort();
    expect(await names(anjali)).toEqual(['m1', 'st1']);
    const cluster = await names(rahul);
    expect(cluster).toEqual(expect.arrayContaining(['c1', 'm1', 'm2', 'st1', 'st2']));
    expect(cluster).not.toContain('st4');
    expect(cluster).not.toContain('m4');
    expect(await names(rahul, '?q=%25')).toEqual([]); // % is searched for, not a wildcard
    expect(await names(anjali, '?q=zzz&selected=st1')).toEqual(['st1']);
    // selected comes first and survives a full page; the page never exceeds limit.
    const full = (await get('/reports/people?limit=1&selected=st1', anjali).expect(200)).body.data as Array<{ id: string }>;
    expect(full.map((person) => person.id)).toEqual(['st1']);
    const two = (await get('/reports/people?limit=2&selected=st1', rahul).expect(200)).body.data as Array<{ id: string }>;
    expect(two).toHaveLength(2);
    expect(two[0]!.id).toBe('st1');
    await get('/reports/people', nisha).expect(403);
  });
});

describe('file attachments', () => {
  const upload = (cookie: string, filename: string, buffer: Buffer) =>
    ctx.http().post(`${API}/reports/files`).set('Origin', ORIGIN).set('Cookie', cookie).attach('file', buffer, filename);

  it('uploads a sniffed PDF and signs the file link in a report', async () => {
    const uploaded = (await upload(nisha, 'price-list.pdf', Buffer.from('%PDF-1.7\n1 0 obj\n')).expect(201)).body.data;
    expect(uploaded).toMatchObject({
      name: 'price-list.pdf',
      contentType: 'application/pdf',
    });
    expect(uploaded.key).toMatch(/^reports\/st1\/.+\.pdf$/);

    const report = (await file(nisha, {
      reports: ['Shared the price list'],
      attachmentMode: 'file',
      attachmentKey: uploaded.key,
      attachmentName: uploaded.name,
    }).expect(201)).body.data as Report & {
      attachment: { type: 'file'; url: string; name: string; size: number; contentType: string };
    };
    expect(report.attachment.type).toBe('file');
    expect(report.attachment.name).toBe('price-list.pdf');
    expect(report.attachment.url).toContain('/api/v1/files');
  });

  it('rejects a renamed binary, another user key, and oversized files', async () => {
    await upload(nisha, 'notes.pdf', Buffer.from([0x00, 0x01, 0x02, 0x03])).expect(415);
    await upload(nisha, 'too-big.pdf', Buffer.alloc(10 * 1024 * 1024 + 1)).expect(413);
    await file(nisha, {
      reports: ['x'],
      attachmentMode: 'file',
      attachmentKey: 'reports/u_admin/not-yours.pdf',
    }).expect(400);
  });

  it('deletes the stored file after deleting the report', async () => {
    const uploaded = (await upload(nisha, 'sheet.txt', Buffer.from('A\nB\n')).expect(201)).body.data;
    const report = await file(nisha, {
      reports: ['Saved a sheet'],
      attachmentMode: 'file',
      attachmentKey: uploaded.key,
    }).expect(201).then((response) => response.body.data as Report);
    const disk = ctx.app.get(Storage).disk('files') as InMemoryDisk;
    expect(disk.keys()).toContain(uploaded.key);
    await send('delete', `/reports/${report.id}`, nisha).expect(200);
    expect(disk.keys()).not.toContain(uploaded.key);
  });

  it('keeps the stored file when only the works are edited', async () => {
    const uploaded = (await upload(nisha, 'kept.txt', Buffer.from('A\nB\n')).expect(201)).body.data;
    const report = (await file(nisha, {
      reports: ['Saved a sheet'],
      attachmentMode: 'file',
      attachmentKey: uploaded.key,
    }).expect(201)).body.data as Report;
    const disk = ctx.app.get(Storage).disk('files') as InMemoryDisk;
    const edited = (await send('patch', `/reports/${report.id}`, nisha, {
      reports: ['Saved a sheet', 'Checked it twice'],
      attachmentMode: 'keep',
    }).expect(200)).body.data as Report;
    expect(edited.attachment?.type).toBe('file');
    expect(disk.keys()).toContain(uploaded.key);
  });
});

describe('approval chain', () => {
  it('disables chains for new reports without changing existing approval history', async () => {
    const existing = await filed(nisha);
    await send('post', `/reports/${existing.id}/approve`, anjali).expect(200);
    const originalChain = (await get(`/reports/${existing.id}`, nisha).expect(200)).body.data.chain;

    await send('patch', '/reports/settings', admin, { approvalsEnabled: false }).expect(200);
    expect((await get(`/reports/${existing.id}`, nisha).expect(200)).body.data.chain).toEqual(originalChain);

    const withoutChain = await filed(anjali);
    expect(withoutChain.chain).toEqual([]);

    await send('patch', '/reports/settings', admin, { approvalsEnabled: true }).expect(200);
    expect((await get(`/reports/${existing.id}`, nisha).expect(200)).body.data.chain).toEqual(originalChain);
    expect((await filed(fathima)).chain).toHaveLength(2);
  });

  it('snapshots the chain and skips a missing approver', async () => {
    await ctx.db.query("update salons set manager_id = null where id = 's1'");
    const report = await filed(nisha);
    const steps = (await get(`/reports/${report.id}`, nisha).expect(200)).body.data.chain;
    expect(steps).toMatchObject([
      { level: 'manager', position: 1, skipped: true, approvedAt: null },
      { level: 'cluster', position: 2, skipped: false, approvedAt: null },
      { level: 'admin', position: 3, skipped: false, approvedAt: null },
    ]);

    await send('post', `/reports/${report.id}/approve`, anjali).expect(403);
    await send('post', `/reports/${report.id}/approve`, rahul).expect(200);
    await send('post', `/reports/${report.id}/approve`, rahul).expect(409);
    await send('post', `/reports/${report.id}/approve`, admin).expect(200);
  });

  it('approves staff manager, cluster, then admin in order', async () => {
    const report = await filed(nisha);
    await send('post', `/reports/${report.id}/approve`, rahul).expect(403);
    await send('post', `/reports/${report.id}/approve`, anjali).expect(200);
    await send('post', `/reports/${report.id}/approve`, anjali).expect(409);
    await send('post', `/reports/${report.id}/approve`, rahul).expect(200);
    await send('post', `/reports/${report.id}/approve`, admin).expect(200);
  });

  it('clears approvals after an edit and changes chains only for new reports', async () => {
    const report = await filed(nisha);
    await send('post', `/reports/${report.id}/approve`, anjali).expect(200);

    await send('patch', `/reports/settings`, admin, { chainStaff: 'manager,cluster' }).expect(200);
    const old = (await get(`/reports/${report.id}`, nisha).expect(200)).body.data;
    expect(old.chain).toHaveLength(3);

    await send('patch', `/reports/${report.id}`, nisha, { reports: ['Changed work'] }).expect(200);
    const edited = (await get(`/reports/${report.id}`, nisha).expect(200)).body.data;
    expect(edited.chain[0].approvedAt).toBeNull();

    await ctx.db.query('delete from reports');
    const newReport = await filed(nisha);
    expect((await get(`/reports/${newReport.id}`, nisha).expect(200)).body.data.chain).toHaveLength(2);
  });

  it('validates gaps and fixed cluster chains', async () => {
    await send('patch', '/reports/settings', admin, { chainStaff: 'manager,admin' }).expect(400);
    await send('patch', '/reports/settings', admin, { chainManager: 'admin,cluster' }).expect(400);
    await send('patch', '/reports/settings', admin, { chainCluster: 'admin' }).expect(200);
  });
});
