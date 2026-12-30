import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { InjectDisk, type StorageDisk } from '@nestjs/storage';
import type { Pool, PoolClient } from 'pg';
import type { Actor } from '../auth/actor.js';
import { ErrorCodes } from '../common/codes.js';
import { addDays, clockLabel, daysBetween, isDate, nowInKolkata, todayInKolkata } from '../common/dates.js';
import { ADMIN_APPROVAL, APPROVE_BY, CLUSTER_ON, parseDays, SUBMIT_BY } from '../checklists/checklists.service.js';
import { assertSalonAccess } from '../common/scope.js';
import { PG_POOL } from '../db/tokens.js';
import { awardApprovalPoints, awardRejectionPoints } from '../points/applications.js';
import { awardChecklistPoints } from '../points/points.service.js';
import { PointsSweeper } from '../points/points.sweeper.js';
import { safeFilename, sniffFile } from '../storage/file-type.js';
import { FILES_DISK } from '../storage/storage.options.js';

/** not started / in progress: today; missed: an earlier day never submitted. */
export type DayStatus = 'not_started' | 'in_progress' | 'submitted' | 'missed' | 'exempt';

/** Where a submitted day is in its two approvals; null until the day is submitted. */
export type Approval = 'waiting_cluster' | 'waiting_admin' | 'approved' | 'rejected' | 'expired' | null;

export type DaySummary = {
  salonId: string;
  salonName: string;
  date: string;
  status: DayStatus;
  managerName: string | null;
  submittedAt: string | null;
  done: number;
  total: number;
  approval: Approval;
  /** The deadlines (India time) in force: ticking and submitting, then approving; null: none. */
  submitBy: string | null;
  approveBy: string | null;
  /** False until the day's checklists close (`submitBy`): approving opens then. */
  approvalOpen: boolean;
  /** False when admin approves alone: the salon has no cluster manager, or their approval is switched off. Once decided, only the levels that did it. */
  needsCluster: boolean;
  /** False when the cluster manager's approval is final (admin approval off in the config). */
  needsAdmin: boolean;
  clusterApprovedAt: string | null;
  clusterApprovedBy: string | null;
  adminApprovedAt: string | null;
  adminApprovedBy: string | null;
  /** Rejected by whoever's turn it was: final, no points. */
  rejectedAt: string | null;
  rejectedBy: string | null;
  rejectionNote: string | null;
};

type ApprovalRow = {
  exempt_days: string | null;
  submit_by: string | null;
  approve_by: string | null;
  needs_cluster: boolean;
  admin_approval: boolean;
  cluster_final: boolean;
  cluster_at: Date | null;
  cluster_by: string | null;
  admin_at: Date | null;
  admin_by: string | null;
  rejected_at: Date | null;
  rejected_by: string | null;
  rejection_note: string | null;
  rejection_photos: Array<{ key: string; name: string; contentType: string }> | null;
};

/** The approval columns every day query adds (salon `s`, record `r`); `day` is the SQL for the day's date. */
const approvalColumns = (day: string) => `(select days from checklist_days_off where from_date <= ${day}
               order by from_date desc limit 1) as exempt_days,
              nullif((select value from settings where key = '${SUBMIT_BY}'), '') as submit_by,
              nullif((select value from settings where key = '${APPROVE_BY}'), '') as approve_by,
              case when ca.record_id is not null or rj.level = 'cluster' then true
                   when aa.record_id is not null or rj.level = 'admin' then false
                   else s.cluster_id is not null and ${CLUSTER_ON} end as needs_cluster,
              coalesce((select value from settings where key = '${ADMIN_APPROVAL}'), '') <> 'off' as admin_approval,
              coalesce(ca.final, false) as cluster_final,
              ca.approved_at as cluster_at, cu.name as cluster_by,
              aa.approved_at as admin_at, au.name as admin_by,
              rj.rejected_at, ru.name as rejected_by, rj.note as rejection_note, rj.photos as rejection_photos`;
const APPROVAL_JOINS = `left join record_approvals ca on ca.record_id = r.id and ca.level = 'cluster'
       left join users cu on cu.id = ca.approved_by
       left join record_approvals aa on aa.record_id = r.id and aa.level = 'admin'
       left join users au on au.id = aa.approved_by
       left join record_rejections rj on rj.record_id = r.id
       left join users ru on ru.id = rj.rejected_by`;

/** A weekday with no checklist (admin's config). */
function isExempt(date: string, exemptDays: string | null): boolean {
  return parseDays(exemptDays).includes(new Date(`${date}T00:00:00Z`).getUTCDay());
}

/** The approvals deadline has passed for this day (only when one is set). */
function approvalsClosed(date: string, approveBy: string | null): boolean {
  if (!approveBy) return false;
  const today = todayInKolkata();
  return date < today || (date === today && nowInKolkata() >= approveBy);
}

/** Approvals open once the day's checklists close (always open when no deadline is set). */
function approvalsOpen(date: string, submitBy: string | null): boolean {
  return !submitBy || date < todayInKolkata() || nowInKolkata() >= submitBy;
}

/** The checklist deadline has passed for this day (only when one is set). */
function fillingClosed(date: string, submitBy: string | null): boolean {
  if (!submitBy) return false;
  const today = todayInKolkata();
  return date < today || (date === today && nowInKolkata() >= submitBy);
}

function approvalOf(submitted: boolean, date: string, row: ApprovalRow) {
  // Admin approves after the cluster manager unless it is switched off; always when there is no cluster
  // manager. A cluster approval made while it was off stays final if it is switched back on.
  const needsAdmin = !row.cluster_final && (row.admin_approval || !row.needs_cluster);
  const approval: Approval = !submitted
    ? null
    : row.rejected_at
      ? 'rejected'
      : row.admin_at || (row.cluster_at && !needsAdmin)
      ? 'approved'
      : approvalsClosed(date, row.approve_by)
        ? 'expired'
        : row.needs_cluster && !row.cluster_at
          ? 'waiting_cluster'
          : 'waiting_admin';
  return {
    approval,
    submitBy: row.submit_by,
    approveBy: row.approve_by,
    /** False until the day's checklists close: nothing can be approved before then. */
    approvalOpen: approvalsOpen(date, row.submit_by),
    needsCluster: row.needs_cluster,
    needsAdmin,
    clusterApprovedAt: row.cluster_at ? row.cluster_at.toISOString() : null,
    clusterApprovedBy: row.cluster_by,
    adminApprovedAt: row.admin_at ? row.admin_at.toISOString() : null,
    adminApprovedBy: row.admin_by,
    rejectedAt: row.rejected_at ? row.rejected_at.toISOString() : null,
    rejectedBy: row.rejected_by,
    rejectionNote: row.rejection_note,
  };
}

export type DayList = {
  id: string;
  name: string;
  /** When its manager submitted this list; it is then locked. */
  submittedAt: string | null;
  submittedByName: string | null;
  /** Its items' points added up: what each of the salon's staff and its manager earn once the day is finally approved; null: none. */
  points: number | null;
  items: Array<{ id: string; text: string; checked: boolean; points: number | null }>;
};
export type Day = DaySummary & {
  submittedByName: string | null;
  fillClosed: boolean;
  lists: DayList[];
  /** A rejected day's photos, each a short-lived link. */
  rejectionPhotos: Array<{ url: string; name: string }>;
};

type DayRow = ApprovalRow & {
  salon_name: string;
  status: 'open' | 'submitted' | null;
  manager_name: string | null;
  submitted_at: Date | null;
  submitted_by_name: string | null;
  lists: DayList[] | null;
};

/** Rejection photos: phone pictures, so up to 4 MB in all, at most five a day. */
export const PHOTO_MAX_BYTES = 4 * 1024 * 1024;
export const MAX_PHOTOS = 5;
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** The longest range one list request may cover. */
export const MAX_RANGE_DAYS = 92;

/**
 * The plain salon checklist (checklist-module.md): the salon's manager ticks today's items and
 * submits once all are ticked; a submitted day is locked. Cluster managers and admin view.
 * Every request is limited to the caller's salons (BR-01).
 */
@Injectable()
export class RecordsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @InjectDisk(FILES_DISK) private readonly files: StorageDisk,
    private readonly points: PointsSweeper,
  ) {}

  async listDays(
    actor: Actor,
    chosen: string[] | undefined,
    from?: string,
    to?: string,
    month?: string,
  ): Promise<DaySummary[]> {
    const today = todayInKolkata();
    let start: string;
    let end: string;
    if (month) {
      // One month is one page; days after today are left out.
      if (month > today.slice(0, 7)) throw this.future();
      const first = `${month}-01`;
      const last = addDays(`${addDays(first, 31).slice(0, 7)}-01`, -1);
      start = from ?? first;
      end = to ?? (last < today ? last : today);
      if (start.slice(0, 7) !== month || end.slice(0, 7) !== month) {
        throw this.invalid('from and to must be inside the month.');
      }
    } else {
      end = to ?? today;
      start = from ?? addDays(end, -6);
    }
    for (const value of [start, end]) if (!isDate(value)) throw this.invalid('Use real dates (YYYY-MM-DD).');
    if (end > today) throw this.future();
    if (start > end) throw this.invalid('The start date must not be after the end date.');
    if (daysBetween(start, end) >= MAX_RANGE_DAYS) throw this.invalid(`Choose at most ${MAX_RANGE_DAYS} days.`);
    // Any salon chosen must be in scope (BR-01); none chosen means all of them.
    for (const id of chosen ?? []) assertSalonAccess(actor, id);
    const salonIds = chosen ? [...new Set(chosen)] : actor.salonIds;

    const result = await this.pool.query<
      ApprovalRow & {
        salonId: string;
        salonName: string;
        date: string;
        status: 'open' | 'submitted' | null;
        managerName: string | null;
        submittedAt: Date | null;
        done: number;
        total: number;
      }
    >(
      `select s.id as "salonId", s.name as "salonName", d.day::date::text as date, r.status,
              m.name as "managerName", r.submitted_at as "submittedAt",
              coalesce(c.done, 0) as done, coalesce(c.total, 0) as total,
              ${approvalColumns('d.day::date')}
       from salons s
       cross join generate_series($2::date, $3::date, interval '1 day') as d(day)
       left join records r on r.salon_id = s.id and r.date = d.day::date
       left join users m on m.id = r.manager_id
       ${APPROVAL_JOINS}
       left join lateral (
         select count(*)::int as total, count(*) filter (where checked)::int as done
         from record_items where record_id = r.id
       ) c on true
       where s.id = any($1::text[])
         and d.day::date >= (s.created_at at time zone 'Asia/Kolkata')::date
       order by d.day desc, s.name, s.id`,
      [salonIds, start, end],
    );
    return result.rows.map(({ exempt_days, submit_by, approve_by, needs_cluster, admin_approval, cluster_final, cluster_at, cluster_by, admin_at, admin_by, rejected_at, rejected_by, rejection_note, rejection_photos, ...row }) => ({
      ...row,
      submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
      status: this.status(row.status, row.date, today, submit_by, exempt_days),
      ...approvalOf(row.status === 'submitted', row.date, {
        exempt_days,
        submit_by,
        approve_by,
        needs_cluster,
        admin_approval,
        cluster_final,
        cluster_at,
        cluster_by,
        admin_at,
        admin_by,
        rejected_at,
        rejected_by,
        rejection_note,
        rejection_photos,
      }),
    }));
  }

  /**
   * One page of salon days, newest first: as many whole days as fit in about `limit` cards for
   * the salons shown (at least one day, at most MAX_RANGE_DAYS). `nextBefore` is the oldest day
   * shown, to ask for the page before it, or null once the salons' first day is reached.
   */
  async pageDays(
    actor: Actor,
    chosen: string[] | undefined,
    limit: number,
    before?: string,
  ): Promise<{ items: DaySummary[]; nextBefore: string | null }> {
    const today = todayInKolkata();
    if (before && !isDate(before)) throw this.invalid('Use a real date (YYYY-MM-DD).');
    if (before && before > addDays(today, 1)) throw this.future();
    for (const id of chosen ?? []) assertSalonAccess(actor, id);
    const salonIds = chosen ? [...new Set(chosen)] : actor.salonIds;
    const first = await this.pool.query<{ first: string | null }>(
      `select min((created_at at time zone 'Asia/Kolkata')::date)::text as first
       from salons where id = any($1::text[])`,
      [salonIds],
    );
    const firstDay = first.rows[0]?.first ?? null;
    const end = before ? addDays(before, -1) : today;
    if (!firstDay || end < firstDay) return { items: [], nextBefore: null };
    const days = Math.min(MAX_RANGE_DAYS, Math.max(1, Math.floor(limit / Math.max(salonIds.length, 1))));
    const proposed = addDays(end, 1 - days);
    const start = proposed > firstDay ? proposed : firstDay;
    const items = await this.listDays(actor, salonIds, start, end);
    return { items, nextBefore: start > firstDay ? start : null };
  }

  async getDay(actor: Actor, salonId: string, date: string): Promise<Day> {
    this.checkDate(date);
    assertSalonAccess(actor, salonId);
    return this.readDay(this.pool, salonId, date);
  }

  /** The salon's manager ticks or unticks one of today's items. */
  async tick(actor: Actor, salonId: string, date: string, itemId: string, checked: boolean): Promise<Day> {
    await this.checkFiller(actor, salonId, date);
    return this.inTransaction(async (client) => {
      await this.startDay(client, actor, salonId, date);
      const record = await this.lockDay(client, salonId, date);
      if (record.status === 'submitted') throw this.locked("Today's checklist is already submitted.");
      await this.assertListsOpen(client, record.id, [itemId]);
      const updated = await client.query(
        'update record_items set checked = $3 where record_id = $1 and item_id = $2',
        [record.id, itemId, checked],
      );
      if (updated.rowCount === 0) {
        throw new HttpException(
          { code: ErrorCodes.NOT_FOUND, message: "That item is not on today's checklist. Reload to see the current one." },
          HttpStatus.NOT_FOUND,
        );
      }
      return this.readDay(client, salonId, date);
    });
  }

  /** Several of today's ticks at once (a list's Save); all or none are saved. */
  async tickMany(actor: Actor, salonId: string, date: string, items: Array<{ id: string; checked: boolean }>): Promise<Day> {
    await this.checkFiller(actor, salonId, date);
    return this.inTransaction(async (client) => {
      await this.startDay(client, actor, salonId, date);
      const record = await this.lockDay(client, salonId, date);
      if (record.status === 'submitted') throw this.locked("Today's checklist is already submitted.");
      await this.assertListsOpen(client, record.id, items.map((item) => item.id));
      const updated = await client.query(
        `update record_items r set checked = x.checked
         from unnest($2::text[], $3::boolean[]) as x(item_id, checked)
         where r.record_id = $1 and r.item_id = x.item_id`,
        [record.id, items.map((item) => item.id), items.map((item) => item.checked)],
      );
      if (updated.rowCount !== items.length) {
        throw new HttpException(
          { code: ErrorCodes.NOT_FOUND, message: "Some items are not on today's checklist. Reload to see the current one." },
          HttpStatus.NOT_FOUND,
        );
      }
      return this.readDay(client, salonId, date);
    });
  }

  /**
   * Submits one list: its ticks (if sent) are saved first, then every item of it must be ticked.
   * The list is then locked; when it is the day's last open list, the day is submitted too.
   */
  async submitList(
    actor: Actor,
    salonId: string,
    date: string,
    listId: string,
    items: Array<{ id: string; checked: boolean }> = [],
  ): Promise<Day> {
    await this.checkFiller(actor, salonId, date);
    return this.inTransaction(async (client) => {
      await this.startDay(client, actor, salonId, date);
      const record = await this.lockDay(client, salonId, date);
      if (record.status === 'submitted') throw this.locked("Today's checklist is already submitted.");
      const list = await client.query<{ missing: number; total: number; submitted: boolean }>(
        `select count(*) filter (where not checked)::int as missing, count(*)::int as total,
                exists (select 1 from record_list_submissions where record_id = $1 and list_id = $2) as submitted
         from record_items where record_id = $1 and list_id = $2`,
        [record.id, listId],
      );
      if (list.rows[0]!.total === 0) {
        throw new HttpException(
          { code: ErrorCodes.NOT_FOUND, message: "That list is not on today's checklist. Reload to see the current one." },
          HttpStatus.NOT_FOUND,
        );
      }
      if (list.rows[0]!.submitted) throw this.locked('This list is already submitted.');
      if (items.length > 0) {
        const saved = await client.query(
          `update record_items r set checked = x.checked
           from unnest($3::text[], $4::boolean[]) as x(item_id, checked)
           where r.record_id = $1 and r.list_id = $2 and r.item_id = x.item_id`,
          [record.id, listId, items.map((item) => item.id), items.map((item) => item.checked)],
        );
        if (saved.rowCount !== items.length) {
          throw new HttpException(
            { code: ErrorCodes.NOT_FOUND, message: 'Some items are not on this list. Reload to see the current one.' },
            HttpStatus.NOT_FOUND,
          );
        }
      }
      const left = await client.query<{ missing: number }>(
        'select count(*) filter (where not checked)::int as missing from record_items where record_id = $1 and list_id = $2',
        [record.id, listId],
      );
      const { missing } = left.rows[0]!;
      if (missing > 0) {
        throw new HttpException(
          { code: ErrorCodes.CHECKLIST_INCOMPLETE, message: `Tick every item first (${missing} left).`, details: { missing } },
          HttpStatus.CONFLICT,
        );
      }
      await client.query(
        'insert into record_list_submissions (record_id, list_id, submitted_by) values ($1, $2, $3)',
        [record.id, listId, actor.id],
      );
      // The last list submits the day.
      await client.query(
        `update records set status = 'submitted', submitted_at = now(), submitted_by = $2
         where id = $1
           and not exists (
             select 1 from (select distinct list_id from record_items where record_id = $1) l
             where not exists (
               select 1 from record_list_submissions s where s.record_id = $1 and s.list_id = l.list_id
             )
           )`,
        [record.id, actor.id],
      );
      return this.readDay(client, salonId, date);
    });
  }

  /**
   * The cluster manager approves a submitted day of one of their salons, then admin approves it
   * (admin alone when the salon has no cluster manager, or their approval is switched off). Each level once, in that order.
   */
  async approve(actor: Actor, salonId: string, date: string): Promise<Day> {
    const { adminApproval } = await this.checkApprover(actor, salonId, date, 'approve');
    let awarded = false;
    const day = await this.inTransaction(async (client) => {
      const { record, level } = await this.turn(client, actor, salonId, date, adminApproval, 'approves');
      // With admin approval off, the cluster manager's approval is final, and stays so.
      await client.query('insert into record_approvals (record_id, level, approved_by, final) values ($1, $2, $3, $4)', [
        record.id,
        level,
        actor.id,
        level === 'cluster' && !adminApproval,
      ]);
      // The final approval gives each list's points to the salon's staff and its manager, and the cluster
      // manager who approved theirs (points.md).
      if (level === 'admin' || !adminApproval) {
        await awardChecklistPoints(client, record.id);
        await awardApprovalPoints(client, record.id);
        awarded = true;
      }
      return this.readDay(client, salonId, date);
    });
    if (awarded) this.points.requestSweep();
    return day;
  }

  /**
   * Whoever's turn it is to approve a submitted day may reject it instead, with a note and up to five
   * photos they uploaded (`upload`). Final: the day is never approved and gives no points.
   */
  async reject(actor: Actor, salonId: string, date: string, note: string, photoKeys: string[] = []): Promise<Day> {
    const { adminApproval } = await this.checkApprover(actor, salonId, date, 'reject');
    const photos = await Promise.all(photoKeys.map((key) => this.ownPhoto(actor, key)));
    let awarded = false;
    const day = await this.inTransaction(async (client) => {
      const { record, level } = await this.turn(client, actor, salonId, date, adminApproval, 'rejects');
      await client.query(
        'insert into record_rejections (record_id, level, rejected_by, note, photos) values ($1, $2, $3, $4, $5::jsonb)',
        [record.id, level, actor.id, note, JSON.stringify(photos)],
      );
      // The cluster manager may earn points for it (points.md, Applications).
      if (level === 'cluster') {
        await awardRejectionPoints(client, record.id);
        awarded = true;
      }
      return this.readDay(client, salonId, date);
    });
    if (awarded) this.points.requestSweep();
    return day;
  }

  /** A rejection photo (§ rejections): multipart image, at most 4 MB; returns its key for `reject`. */
  async upload(actor: Actor, input: { buffer: Buffer; filename: string }): Promise<{ key: string; name: string; contentType: string }> {
    if (actor.role !== 'cluster' && actor.role !== 'admin') {
      throw new HttpException({ code: ErrorCodes.FORBIDDEN, message: 'Only the cluster manager or admin rejects a checklist.' }, HttpStatus.FORBIDDEN);
    }
    if (input.buffer.length > PHOTO_MAX_BYTES) {
      throw new HttpException({ code: ErrorCodes.FILE_TOO_LARGE, message: 'A photo can be at most 4 MB.' }, HttpStatus.PAYLOAD_TOO_LARGE);
    }
    const detected = sniffFile(input.buffer, input.filename);
    if (!detected || !PHOTO_TYPES.has(detected.contentType)) {
      throw new HttpException({ code: ErrorCodes.INVALID_IMAGE, message: 'Use a JPEG, PNG or WebP photo.' }, HttpStatus.UNSUPPORTED_MEDIA_TYPE);
    }
    const key = `records/${actor.id}/${randomUUID()}.${detected.extension}`;
    const name = safeFilename(input.filename);
    await this.files.put(key, input.buffer, {
      contentType: detected.contentType,
      contentLength: input.buffer.length,
      contentDisposition: `inline; filename="${name}"`,
      metadata: { originalname: name },
    });
    return { key, name, contentType: detected.contentType };
  }

  /** Role, salon and the approval window, before any write. */
  private async checkApprover(actor: Actor, salonId: string, date: string, verb: 'approve' | 'reject') {
    this.checkDate(date);
    if (actor.role !== 'cluster' && actor.role !== 'admin') {
      throw new HttpException(
        { code: ErrorCodes.FORBIDDEN, message: `Only the cluster manager or admin ${verb === 'approve' ? 'approves' : 'rejects'} a checklist.` },
        HttpStatus.FORBIDDEN,
      );
    }
    assertSalonAccess(actor, salonId);
    const deadlines = await this.deadlines();
    if (!approvalsOpen(date, deadlines.submitBy)) throw this.locked(`Approvals open at ${clockLabel(deadlines.submitBy!)}, when the checklists close.`);
    if (approvalsClosed(date, deadlines.approveBy)) {
      throw this.locked(`Approvals for this day closed at ${clockLabel(deadlines.approveBy!)}.`);
    }
    return deadlines;
  }

  /**
   * The locked, submitted day and the caller's level, once it is their turn: the cluster manager first,
   * then admin (unless the cluster manager's approval is final); never after a rejection.
   */
  private async turn(client: PoolClient, actor: Actor, salonId: string, date: string, adminApproval: boolean, verb: string) {
    const found = await client.query<{ id: string; status: string; needs_cluster: boolean; cluster_on: boolean; rejected: boolean }>(
      `select r.id, r.status, s.cluster_id is not null and ${CLUSTER_ON} as needs_cluster, ${CLUSTER_ON} as cluster_on,
              exists (select 1 from record_rejections x where x.record_id = r.id) as rejected
       from records r join salons s on s.id = r.salon_id
       where r.salon_id = $1 and r.date = $2 for update of r`,
      [salonId, date],
    );
    const record = found.rows[0];
    if (!record || record.status !== 'submitted') {
      throw new HttpException(
        { code: ErrorCodes.CHECKLIST_INCOMPLETE, message: 'Every list must be submitted before the day can be approved.' },
        HttpStatus.CONFLICT,
      );
    }
    if (record.rejected) throw this.locked('This day was rejected.');
    const done = await client.query<{ level: string; final: boolean }>('select level, final from record_approvals where record_id = $1', [record.id]);
    const levels = done.rows.map((row) => row.level);
    const level = actor.role === 'cluster' ? 'cluster' : 'admin';
    if (levels.includes(level)) throw this.locked('This day is already approved at your level.');
    if (level === 'cluster' && !record.cluster_on) {
      throw new HttpException(
        { code: ErrorCodes.FORBIDDEN, message: 'Cluster manager approval is off: admin approves, and you can only view.' },
        HttpStatus.FORBIDDEN,
      );
    }
    // A day already finally approved (the cluster manager's, while admin approval was off) is not rejected.
    if (verb === 'rejects' && done.rows.some((row) => row.final)) throw this.locked('This day is already approved.');
    if (level === 'admin' && record.needs_cluster && !adminApproval) {
      throw new HttpException(
        { code: ErrorCodes.FORBIDDEN, message: "Admin approval is off: the cluster manager's approval is final." },
        HttpStatus.FORBIDDEN,
      );
    }
    if (level === 'admin' && record.needs_cluster && !levels.includes('cluster')) {
      throw new HttpException({ code: ErrorCodes.FORBIDDEN, message: `The cluster manager ${verb} first.` }, HttpStatus.FORBIDDEN);
    }
    if (level === 'cluster' && levels.includes('admin')) throw this.locked('Admin has already approved this day.');
    return { record, level };
  }

  /** A photo the caller uploaded (never someone else's key). */
  private async ownPhoto(actor: Actor, key: string): Promise<{ key: string; name: string; contentType: string }> {
    const invalid = (message: string) => new HttpException({ code: ErrorCodes.VALIDATION, message }, HttpStatus.BAD_REQUEST);
    if (!key.startsWith(`records/${actor.id}/`) || key.includes('..')) throw invalid('That photo does not belong to you.');
    if (!(await this.files.exists(key))) throw invalid('That uploaded photo does not exist.');
    const stat = await this.files.stat(key);
    if (!PHOTO_TYPES.has(stat.contentType)) throw invalid('That upload is not a photo.');
    return { key, name: stat.metadata.originalname || key.split('/').pop() || 'photo', contentType: stat.contentType };
  }

  /** Items of a submitted list cannot change. */
  private async assertListsOpen(client: PoolClient, recordId: string, itemIds: string[]): Promise<void> {
    const closed = await client.query(
      `select 1 from record_items i
       join record_list_submissions s on s.record_id = i.record_id and s.list_id = i.list_id
       where i.record_id = $1 and i.item_id = any($2::text[]) limit 1`,
      [recordId, itemIds],
    );
    if (closed.rowCount) throw this.locked('That list is already submitted.');
  }

  /** Makes today's record with a copy of the current items, once (BR-05, BR-16). */
  private async startDay(client: PoolClient, actor: Actor, salonId: string, date: string): Promise<void> {
    const id = randomUUID();
    const made = await client.query(
      `insert into records (id, salon_id, date, manager_id) values ($1, $2, $3, $4)
       on conflict (salon_id, date) do nothing`,
      [id, salonId, date, actor.id],
    );
    if (made.rowCount === 0) return;
    await client.query(
      `insert into record_items (record_id, item_id, list_id, list_name, list_sort, text, sort, points)
       select $1, i.id, l.id, l.name, l.sort, i.text, i.sort, i.points
       from list_items i join lists l on l.id = i.list_id
       where l.kind = 'day'`,
      [id],
    );
  }

  private async lockDay(client: PoolClient, salonId: string, date: string): Promise<{ id: string; status: string }> {
    const result = await client.query<{ id: string; status: string }>(
      'select id, status from records where salon_id = $1 and date = $2 for update',
      [salonId, date],
    );
    return result.rows[0]!;
  }

  /**
   * One salon day. Before it starts, today shows the current lists, all unticked; an earlier
   * day that never started has no items.
   */
  private async readDay(client: Pool | PoolClient, salonId: string, date: string): Promise<Day> {
    const result = await client.query<DayRow>(
      `select s.name as salon_name, r.status, m.name as manager_name, r.submitted_at,
              b.name as submitted_by_name, ${approvalColumns('$2::date')},
              case when r.id is not null then (
                select json_agg(json_build_object('id', x.list_id, 'name', x.list_name, 'points', x.points, 'items', x.items,
                                                  'submittedAt', ls.submitted_at, 'submittedByName', lb.name)
                                order by x.list_sort, x.list_id)
                from (
                  select list_id, list_name, list_sort, sum(points)::int as points,
                         json_agg(json_build_object('id', item_id, 'text', text, 'checked', checked, 'points', points)
                                  order by sort, item_id) as items
                  from record_items where record_id = r.id
                  group by list_id, list_name, list_sort
                ) x
                left join record_list_submissions ls on ls.record_id = r.id and ls.list_id = x.list_id
                left join users lb on lb.id = ls.submitted_by
              ) when $2::date = $3::date then (
                select json_agg(json_build_object('id', l.id, 'name', l.name, 'submittedAt', null,
                                                  'points', (select sum(i.points)::int from list_items i where i.list_id = l.id),
                                                  'submittedByName', null, 'items', (
                         select coalesce(json_agg(json_build_object('id', i.id, 'text', i.text, 'checked', false, 'points', i.points)
                                                  order by i.sort, i.id), '[]')
                         from list_items i where i.list_id = l.id
                       )) order by l.sort, l.id)
                from lists l where l.kind = 'day'
              ) end as lists
       from salons s
       left join records r on r.salon_id = s.id and r.date = $2::date
       left join users m on m.id = r.manager_id
       left join users b on b.id = r.submitted_by
       ${APPROVAL_JOINS}
       where s.id = $1`,
      [salonId, date, todayInKolkata()],
    );
    const row = result.rows[0];
    if (!row) throw new HttpException({ code: ErrorCodes.NOT_FOUND, message: 'That salon no longer exists.' }, HttpStatus.NOT_FOUND);
    const lists = row.lists ?? [];
    const items = lists.flatMap((list) => list.items);
    return {
      salonId,
      salonName: row.salon_name,
      date,
      status: this.status(row.status, date, todayInKolkata(), row.submit_by, row.exempt_days),
      managerName: row.manager_name,
      submittedAt: row.submitted_at ? row.submitted_at.toISOString() : null,
      submittedByName: row.submitted_by_name,
      done: row.status ? items.filter((item) => item.checked).length : 0,
      total: row.status ? items.length : 0,
      ...approvalOf(row.status === 'submitted', date, row),
      /** Ticking and submitting is over for this day. */
      fillClosed: date !== todayInKolkata() || fillingClosed(date, row.submit_by) || isExempt(date, row.exempt_days),
      lists,
      rejectionPhotos: await Promise.all(
        (row.rejection_photos ?? []).map(async (photo) => ({
          url: await this.files.signedUrl(photo.key, { expiresIn: '15m', filename: photo.name, disposition: 'inline' }),
          name: photo.name,
        })),
      ),
    };
  }

  private status(
    stored: 'open' | 'submitted' | null,
    date: string,
    today: string,
    submitBy: string | null,
    exemptDays: string | null,
  ): DayStatus {
    if (stored === 'submitted') return 'submitted';
    // A weekday off wins over anything not submitted: never missed, nothing to fill in.
    if (isExempt(date, exemptDays)) return 'exempt';
    if (date < today || fillingClosed(date, submitBy)) return 'missed';
    return stored === 'open' ? 'in_progress' : 'not_started';
  }

  /** Only the salon's own manager, only today, only before the checklist deadline. */
  private async checkFiller(actor: Actor, salonId: string, date: string): Promise<void> {
    this.checkDate(date);
    if (actor.role !== 'manager') {
      throw new HttpException(
        { code: ErrorCodes.FORBIDDEN, message: "Only the salon's manager fills in its checklist." },
        HttpStatus.FORBIDDEN,
      );
    }
    assertSalonAccess(actor, salonId);
    if (date !== todayInKolkata()) throw this.locked("Only today's checklist can be changed.");
    const { submitBy } = await this.deadlines();
    if (isExempt(date, await this.daysOffOn(date))) throw this.locked('There is no checklist today.');
    if (fillingClosed(date, submitBy)) throw this.locked(`Checklists closed at ${clockLabel(submitBy!)} today.`);
  }

  private async deadlines(): Promise<{
    submitBy: string | null;
    approveBy: string | null;
    adminApproval: boolean;
  }> {
    const result = await this.pool.query<{ key: string; value: string }>(
      'select key, value from settings where key = any($1::text[])',
      [[SUBMIT_BY, APPROVE_BY, ADMIN_APPROVAL]],
    );
    const value = (key: string) => result.rows.find((row) => row.key === key)?.value || null;
    return {
      submitBy: value(SUBMIT_BY),
      approveBy: value(APPROVE_BY),
      adminApproval: value(ADMIN_APPROVAL) !== 'off',
    };
  }

  /** The weekdays off in force on a date (dated: a change never rewrites past days). */
  private async daysOffOn(date: string): Promise<string | null> {
    const result = await this.pool.query<{ days: string }>(
      'select days from checklist_days_off where from_date <= $1 order by from_date desc limit 1',
      [date],
    );
    return result.rows[0]?.days ?? null;
  }

  private checkDate(date: string): void {
    if (!isDate(date)) throw this.invalid('Use a real date (YYYY-MM-DD).');
    if (date > todayInKolkata()) throw this.future();
  }

  private async inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const result = await work(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  private invalid(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.VALIDATION, message, details: { message: [message] } }, HttpStatus.BAD_REQUEST);
  }

  private future(): HttpException {
    return new HttpException({ code: ErrorCodes.FUTURE_DATE, message: 'That day has not come yet.' }, HttpStatus.BAD_REQUEST);
  }

  private locked(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.RECORD_LOCKED, message }, HttpStatus.CONFLICT);
  }
}
