import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { InjectDisk, type StorageDisk } from '@nestjs/storage';
import type { Pool } from 'pg';
import type { Actor } from '../auth/actor.js';
import { ErrorCodes } from '../common/codes.js';
import { addDays, daysBetween, isDate, todayInKolkata } from '../common/dates.js';
import { PG_POOL } from '../db/tokens.js';
import { safeFilename, sniffFile } from '../storage/file-type.js';
import { FILES_DISK } from '../storage/storage.options.js';
import { leaveDays } from './leave-days.js';
import { LEAVE_TYPES } from '../db/schema/leaves.js';
import type { ApplyLeaveDto, AttendanceMark, LeaveAttachDto, LeaveSettingsDto, LeaveStatus, LeaveType, ListLeavesDto, LeavePeopleDto } from './leaves.dto.js';

const PAGE_SIZE = 20;
/** Staffs tab: people a page, and one person's records a page. */
const PEOPLE_PAGE_SIZE = 100;
const MAX_BACK_DAYS = 7;
/** An off day starts at most this many days after the day it is applied for (L8). */
const MAX_AHEAD_DAYS = 30;
const MAX_LENGTH_DAYS = 60;
const FILE_LIMIT = 10 * 1024 * 1024;
/** Minutes the applicant can cancel their request after sending it, as Reports' edit window. */
export const CANCEL_WINDOW_MINUTES = 15;
/** Types whose reason is optional. */
const REASON_OPTIONAL = ['casual', 'comp_off'];
/** Leave types asked "was the person at work?" after a rejection: the ones taken on the day. */
const ATTENDANCE_TYPES = ['sick', 'emergency'];
/** Leave nobody can plan for: the prior notice does not apply. */
const NOTICE_EXEMPT: readonly string[] = ['sick', 'emergency'];

export type LeaveSettings = {
  noticeDays: number;
  noticeExempt: readonly string[];
  sickReportRequired: boolean;
  emergencyProofRequired: boolean;
  hrCanDelete: boolean;
  casualPerMonth: number;
  adminApproval: boolean;
  leaveTypes: LeaveType[];
  updatedAt: string | null;
  updatedBy: string | null;
};

type Named = { id: string; name: string };

export type Leave = {
  id: string;
  person: Named & { role: string };
  appliedBy: Named;
  salon: Named | null;
  type: string;
  from: string;
  to: string;
  half: 'full' | 'first' | 'second';
  days: number;
  reason: string | null;
  attachment: { name: string; size: number; contentType: string } | null;
  status: LeaveStatus;
  decidedBy: Named | null;
  decidedAt: string | null;
  decisionNote: string | null;
  /** The HR step when admin approves after HR. */
  hrDecidedBy: Named | null;
  hrDecidedAt: string | null;
  hrNote: string | null;
  /** After a rejection: was the person at work? Null until HR or admin marks it. */
  attendance: AttendanceMark | null;
  attendanceBy: Named | null;
  attendanceAt: string | null;
  createdAt: string;
  /** Until when the applicant may cancel their request (CANCEL_WINDOW_MINUTES after sending it). */
  cancellableUntil: string;
  /** Waiting, and a mandatory medical certificate or proof is not submitted yet: shown as "Waiting for document". */
  waitingForDocument: boolean;
  /** Comp off: the past day the applicant worked; null until they pick it. */
  workedOn: string | null;
  /** Comp off, waiting, and the worked day is not picked yet: shown as "Waiting for worked day". */
  waitingForWorkedDay: boolean;
  canDecide: boolean;
  canCancel: boolean;
  /** HR or admin, on a rejected off day whose first day has come. */
  canMarkAttendance: boolean;
  /** For HR or admin on a rejected off day: the day marking opens (its first day); null for everyone else. */
  attendanceOpensOn: string | null;
};

type Rules = { adminApproval: boolean; sickReportRequired: boolean; emergencyProofRequired: boolean };

type Row = Omit<Leave, 'days' | 'attachment' | 'decidedAt' | 'hrDecidedAt' | 'createdAt' | 'attendanceAt' | 'cancellableUntil' | 'waitingForDocument' | 'waitingForWorkedDay' | 'canDecide' | 'canCancel' | 'canMarkAttendance' | 'attendanceOpensOn'> & {
  attendanceAt: Date | null;
  attachmentKey: string | null;
  attachmentName: string | null;
  attachmentSize: number | null;
  attachmentContentType: string | null;
  decidedAt: Date | null;
  hrDecidedAt: Date | null;
  createdAt: Date;
};

/** One application with its people, in the shape the API returns. `l`, `p` are the aliases VISIBLE uses. */
const SELECT = `
  select l.id, l.type, l.from_date::text as "from", l.to_date::text as "to", l.half, l.reason,
         l.status, l.decision_note as "decisionNote", l.decided_at as "decidedAt",
         l.hr_note as "hrNote", l.hr_decided_at as "hrDecidedAt",
         l.attendance, l.attendance_at as "attendanceAt", l.worked_on::text as "workedOn",
         case when m.id is null then null else json_build_object('id', m.id, 'name', m.name) end as "attendanceBy",
         l.created_at as "createdAt", l.attachment_key as "attachmentKey", l.attachment_name as "attachmentName",
         l.attachment_size as "attachmentSize", l.attachment_content_type as "attachmentContentType",
         json_build_object('id', p.id, 'name', p.name, 'role', p.role) as person,
         json_build_object('id', a.id, 'name', a.name) as "appliedBy",
         case when s.id is null then null else json_build_object('id', s.id, 'name', s.name) end as salon,
         case when d.id is null then null else json_build_object('id', d.id, 'name', d.name) end as "decidedBy",
         case when h.id is null then null else json_build_object('id', h.id, 'name', h.name) end as "hrDecidedBy"
  from leaves l
  join users p on p.id = l.person_id
  join users a on a.id = l.applied_by
  left join salons s on s.id = l.salon_id
  left join users d on d.id = l.decided_by
  left join users h on h.id = l.hr_decided_by
  left join users m on m.id = l.attendance_by`;

/**
 * Who sees an application (L6), with $1 role, $2 id, $3 salon ids: HR and admin all; everyone their
 * own and those they applied for; a salon manager their salon's staff; a cluster manager the salon
 * managers and staff of their salons.
 */
const VISIBLE = `(
  $1 in ('admin', 'hr')
  or l.person_id = $2 or l.applied_by = $2
  or ($1 = 'manager' and p.role = 'staff' and l.salon_id = any($3::text[]))
  or ($1 = 'cluster' and p.role in ('manager', 'staff') and l.salon_id = any($3::text[]))
)`;

/** Who takes off days: everyone but admin. */
const APPLICANT_ROLES = ['hr', 'cluster', 'manager', 'staff'];

/** HR's own off days skip the HR step: only admin decides, marks or deletes them (L5), never HR. */
const adminOnly = (row: { person: { role: string } }) => row.person.role === 'hr';

/** A person on the Staffs tab, with this month's off days. */
export type LeavePerson = {
  id: string;
  name: string;
  role: string;
  active: boolean;
  salon: Named | null;
  summary: LeaveSummary;
};

/**
 * One month of a person's off days. `days`: approved off days and unapproved leave (rejected, but the
 * person was away), only the part inside the month, a half day 0.5. The counts are applications touching the month.
 */
export type LeaveSummary = { month: string; days: number; waiting: number; approved: number; unapproved: number; total: number };

/**
 * The LeaveSummary of person `p` (alias) for `month` (a YYYY-MM parameter), counting only leave of the
 * salons in `salonIds` (a text[] parameter; null = every salon, for HR and admin).
 */
const SUMMARY = (month: string, salonIds: string) => `
  (select json_build_object(
     'month', ${month}::text,
     'days', coalesce(sum(case when l.status = 'approved' or l.attendance = 'unapproved'
                               then case when l.half <> 'full' then 0.5 else least(l.to_date, b.me) - greatest(l.from_date, b.ms) + 1 end end), 0)::float,
     'waiting', count(*) filter (where l.status in ('pending', 'hr_approved')),
     'approved', count(*) filter (where l.status = 'approved'),
     'unapproved', count(*) filter (where l.status = 'rejected' and l.attendance = 'unapproved'),
     'total', count(*))
   from (select to_date(${month}::text || '-01', 'YYYY-MM-DD') as ms,
                (to_date(${month}::text || '-01', 'YYYY-MM-DD') + interval '1 month - 1 day')::date as me) b
   join leaves l on l.person_id = p.id and l.from_date <= b.me and l.to_date >= b.ms
     and (${salonIds}::text[] is null or l.salon_id = any(${salonIds}::text[])))`;

/** Leave applications and their decisions (leave-module.md). */
@Injectable()
export class LeavesService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @InjectDisk(FILES_DISK) private readonly files: StorageDisk,
  ) {}

  /** A page of applications in view, in one statement. */
  async list(actor: Actor, query: ListLeavesDto) {
    const status = query.status ?? 'all';
    const page = query.page ?? 1;
    if (query.salonId && query.salonId !== 'none' && !this.seesAllSalons(actor) && !actor.salonIds.includes(query.salonId)) {
      throw this.outOfScope();
    }
    const result = await this.pool.query<{ items: Row[] | null; total: number }>(
      `with rules as (
         select sick_report_required as sick, emergency_proof_required as emergency from leave_settings limit 1
       ),
       visible as (
         ${SELECT}
         where ${VISIBLE}
       ),
       flagged as (
         -- Waiting on the applicant: a mandatory certificate or proof, or a comp off's worked day, not given yet.
         select v.*, (v.status in ('pending', 'hr_approved') and v."attachmentKey" is null
                      and ((v.type = 'sick' and coalesce((select sick from rules), false))
                           or (v.type = 'emergency' and coalesce((select emergency from rules), false))))
                or (v.status in ('pending', 'hr_approved') and v.type = 'comp_off' and v."workedOn" is null) as doc_wait
         from visible v
       ),
       chosen as (
         select * from flagged v
         where ($4 = 'all'
                or ($4 = 'document' and v.doc_wait)
                or ($4 = 'pending' and v.status = 'pending' and not v.doc_wait)
                or ($4 not in ('pending', 'document') and v.status = $4)
                or ($4 = 'unapproved' and v.status = 'rejected' and v.attendance = 'unapproved'))
           and ($5::text is null or ($5 = 'none' and v.salon is null) or (v.salon->>'id') = $5)
           and ($6::text is null
                or ($6 = 'true' and ((v.person->>'id') = $2 or (v."appliedBy"->>'id') = $2))
                or ($6 = 'false' and (v.person->>'id') <> $2))
           and ($8::text is null or (v."from" <= $8 || '-31' and v."to" >= $8 || '-01'))
           and ($9::text is null or (v."from" <= $10 and v."to" >= $9))
       )
       select
         (select json_agg(c order by
                   case when $4 = 'pending' then c."from" end asc,
                   case when $4 <> 'pending' then c."createdAt" end desc, c.id)
          from (select * from chosen
                order by case when $4 = 'pending' then "from" end asc,
                         case when $4 <> 'pending' then "createdAt" end desc, id
                limit ${PAGE_SIZE} offset $7) c) as items,
         (select count(*)::int from chosen) as total`,
      [actor.role, actor.id, actor.salonIds, status, query.salonId ?? null, query.mine ?? null, (page - 1) * PAGE_SIZE, query.month ?? null,
        query.from ?? null, query.to ?? null],
    );
    const row = result.rows[0]!;
    const rules = await this.rules();
    return {
      items: (row.items ?? []).map((item) => this.toLeave(actor, item, rules)),
      page,
      total: row.total,
      hasMore: page * PAGE_SIZE < row.total,
    };
  }

  /**
   * Staffs tab: active people who take off days, and anyone deactivated who has records, by name; a
   * salon manager under the salon they run. HR and admin get everyone; a cluster manager the managers
   * and staff of their salons; a salon manager their staff (view only). 100 a page.
   */
  async people(actor: Actor, query: LeavePeopleDto) {
    const page = query.page ?? 1;
    if (query.salonId && query.salonId !== 'none' && !this.seesAllSalons(actor) && !actor.salonIds.includes(query.salonId)) {
      throw this.outOfScope();
    }
    const month = todayInKolkata().slice(0, 7);
    const result = await this.pool.query<{ items: LeavePerson[] | null; total: number }>(
      `with people as (
         select p.id, p.name, p.role, p.active,
                coalesce(p.salon_id, (select id from salons where manager_id = p.id order by id limit 1)) as salon_id
         from users p
         where p.role = any($1::text[])
           and (p.active or exists (select 1 from leaves l where l.person_id = p.id))
       ),
       chosen as (
         select p.*, s.name as salon_name from people p left join salons s on s.id = p.salon_id
         where ($2::text is null or p.name ilike '%' || $2 || '%')
           and ($3::text is null or ($3 = 'none' and p.role in ('cluster', 'hr')) or p.salon_id = $3)
           and ($6::text[] is null or p.salon_id = any($6::text[]))
       )
       select
         (select json_agg(json_build_object(
                   'id', p.id, 'name', p.name, 'role', p.role, 'active', p.active,
                   'salon', case when p.salon_id is null then null else json_build_object('id', p.salon_id, 'name', p.salon_name) end,
                   'summary', ${SUMMARY('$4', '$6')}) order by p.active desc, lower(p.name), p.id)
          from (select * from chosen order by active desc, lower(name), id limit ${PEOPLE_PAGE_SIZE} offset $5) p) as items,
         (select count(*)::int from chosen) as total`,
      [this.peopleRoles(actor), query.search?.trim() || null, query.salonId ?? null, month, (page - 1) * PEOPLE_PAGE_SIZE, this.salonScope(actor)],
    );
    const row = result.rows[0]!;
    return { items: row.items ?? [], page, total: row.total, hasMore: page * PEOPLE_PAGE_SIZE < row.total };
  }

  /** One person's off days touching `month` (default this month), for whoever sees that person on the Staffs tab, newest first, with the month's totals. 100 a page. */
  async personLeaves(actor: Actor, personId: string, page: number, month = todayInKolkata().slice(0, 7), all = false) {
    const person = await this.pool.query<Omit<LeavePerson, 'salon'> & { salon: Named | null }>(
      `select p.id, p.name, p.role, p.active,
              (select json_build_object('id', s.id, 'name', s.name) from salons s
               where s.id = p.salon_id or s.manager_id = p.id order by s.id limit 1) as salon,
              ${SUMMARY('$2', '$4')} as summary
       from users p where p.id = $1 and p.role = any($3::text[])
         and ($4::text[] is null or p.salon_id = any($4::text[])
              or exists (select 1 from salons s where s.manager_id = p.id and s.id = any($4::text[])))`,
      [personId, month, this.peopleRoles(actor), this.salonScope(actor)],
    );
    if (!person.rowCount) {
      throw new HttpException({ code: ErrorCodes.NOT_FOUND, message: 'No such person.' }, HttpStatus.NOT_FOUND);
    }
    // HR and admin see every record; managers only those of their salons (L6).
    const rows = await this.pool.query<Row & { total: number }>(
      `select r.*, count(*) over ()::int as total
       from (${SELECT} where l.person_id = $1
             and ($5 or (l.from_date <= ($3 || '-01')::date + interval '1 month - 1 day' and l.to_date >= ($3 || '-01')::date))
             and ($4::text[] is null or l.salon_id = any($4::text[]))) r
       order by r."from" desc, r."createdAt" desc, r.id
       limit ${PEOPLE_PAGE_SIZE} offset $2`,
      [personId, (page - 1) * PEOPLE_PAGE_SIZE, month, this.salonScope(actor), all],
    );
    const rules = await this.rules();
    // Past the last page there are no rows: the month's count stands in (for all months, 0 is only right on page 1).
    const total = rows.rows[0]?.total ?? (page === 1 || all ? 0 : person.rows[0]!.summary.total);
    return {
      person: person.rows[0]!,
      items: rows.rows.map((row) => this.toLeave(actor, row, rules)),
      page,
      total,
      hasMore: page * PEOPLE_PAGE_SIZE < total,
    };
  }

  /** One application. */
  async get(actor: Actor, id: string) {
    const row = await this.find(actor, id);
    return this.toLeave(actor, row, await this.rules());
  }

  /** A short-lived download link for the attachment, signed when Download is clicked (so it never goes stale on screen). */
  async fileUrl(actor: Actor, id: string): Promise<{ url: string }> {
    const row = await this.find(actor, id);
    if (!row.attachmentKey) throw new HttpException({ code: ErrorCodes.NOT_FOUND, message: 'This off day has no attachment.' }, HttpStatus.NOT_FOUND);
    const url = await this.files.signedUrl(row.attachmentKey, { expiresIn: '5m', filename: row.attachmentName ?? undefined, disposition: 'attachment' });
    return { url };
  }

  async history(actor: Actor, id: string, page = 1) {
    await this.find(actor, id);
    const result = await this.pool.query<{ action: string; note: string | null; at: Date; actor: string | null; actorRole: string | null }>(
      `select g.action, g.note, g.created_at as at, u.name as actor, u.role as "actorRole"
       from leave_activity_log g left join users u on u.id = g.actor_id
       where g.leave_id = $1
       order by g.id desc
       limit ${PAGE_SIZE + 1} offset $2`,
      [id, (page - 1) * PAGE_SIZE],
    );
    return {
      items: result.rows.slice(0, PAGE_SIZE).map((item) => ({ ...item, at: item.at.toISOString() })),
      page,
      hasMore: result.rows.length > PAGE_SIZE,
    };
  }

  async upload(actor: Actor, input: { buffer: Buffer; filename: string }) {
    if (input.buffer.length > FILE_LIMIT) {
      throw new HttpException({ code: ErrorCodes.FILE_TOO_LARGE, message: 'An attachment can be at most 10 MB.' }, HttpStatus.PAYLOAD_TOO_LARGE);
    }
    const detected = sniffFile(input.buffer, input.filename);
    if (!detected || !(detected.contentType.startsWith('image/') || detected.contentType === 'application/pdf')) {
      throw new HttpException(
        { code: ErrorCodes.VALIDATION, message: 'Attach a photo or a PDF.' },
        HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      );
    }
    const key = `leaves/${actor.id}/${randomUUID()}.${detected.extension}`;
    await this.files.put(key, input.buffer, {
      contentType: detected.contentType,
      contentLength: input.buffer.length,
      contentDisposition: `attachment; filename="${safeFilename(input.filename)}"`,
      metadata: { originalname: safeFilename(input.filename) },
    });
    return { key, name: input.filename, size: input.buffer.length, contentType: detected.contentType };
  }

  /** The leave policies (everyone reads them; admin edits). */
  async settings(): Promise<LeaveSettings> {
    const result = await this.pool.query<Omit<LeaveSettings, 'noticeExempt'>>(
      `select s.notice_days as "noticeDays", s.sick_report_required as "sickReportRequired", s.emergency_proof_required as "emergencyProofRequired", s.admin_approval as "adminApproval", s.hr_can_delete as "hrCanDelete", s.casual_per_month as "casualPerMonth", s.leave_types as "leaveTypes",
              s.updated_at as "updatedAt", u.name as "updatedBy"
       from leave_settings s left join users u on u.id = s.updated_by limit 1`,
    );
    const row = result.rows[0];
    return {
      noticeDays: row?.noticeDays ?? 0,
      noticeExempt: NOTICE_EXEMPT,
      sickReportRequired: row?.sickReportRequired ?? false,
      emergencyProofRequired: row?.emergencyProofRequired ?? false,
      adminApproval: row?.adminApproval ?? true,
      hrCanDelete: row?.hrCanDelete ?? false,
      casualPerMonth: row?.casualPerMonth ?? 0,
      leaveTypes: row?.leaveTypes ?? [...LEAVE_TYPES],
      updatedAt: row?.updatedAt ? new Date(row.updatedAt).toISOString() : null,
      updatedBy: row?.updatedBy ?? null,
    };
  }

  async saveSettings(actor: Actor, input: LeaveSettingsDto): Promise<LeaveSettings> {
    const types = LEAVE_TYPES.filter((type) => input.leaveTypes.includes(type));
    await this.pool.query(
      `insert into leave_settings (id, notice_days, sick_report_required, emergency_proof_required, admin_approval, hr_can_delete, casual_per_month, leave_types, updated_by, updated_at)
       values (true, $1, $2, $5, $6, $7, $8, $3, $4, now())
       on conflict (id) do update set notice_days = excluded.notice_days, sick_report_required = excluded.sick_report_required,
         emergency_proof_required = excluded.emergency_proof_required, admin_approval = excluded.admin_approval, hr_can_delete = excluded.hr_can_delete, casual_per_month = excluded.casual_per_month,
         leave_types = excluded.leave_types, updated_by = excluded.updated_by, updated_at = now()`,
      [input.noticeDays, input.sickReportRequired, types, actor.id, input.emergencyProofRequired, input.adminApproval, input.hrCanDelete, input.casualPerMonth],
    );
    return this.settings();
  }

  /** The applicant adds (or replaces) the report on their own waiting application. */
  async attach(actor: Actor, id: string, input: LeaveAttachDto) {
    const row = await this.find(actor, id);
    if (row.person.id !== actor.id) throw this.forbidden('Only the applicant can add a report.');
    if (row.status !== 'pending' && row.status !== 'hr_approved') throw this.conflict('This application is no longer waiting for a decision.');
    const file = await this.attachment(actor, input.attachmentKey, input.attachmentName);
    const result = await this.pool.query(
      `with changed as (
         update leaves set attachment_key = $3, attachment_name = $4, attachment_size = $5, attachment_content_type = $6, updated_at = now()
         where id = $1 and status in ('pending', 'hr_approved') and person_id = $2
         returning id
       )
       insert into leave_activity_log (leave_id, actor_id, action, note) select id, $2, 'attached', $4 from changed returning leave_id`,
      [id, actor.id, file.key, file.name, file.size, file.contentType],
    );
    if (!result.rowCount) throw this.conflict('This application is no longer waiting for a decision.');
    // The replaced file is no longer reachable: remove it from storage (best effort).
    if (row.attachmentKey && row.attachmentKey !== file.key) await this.deleteFileBestEffort(row.attachmentKey);
    return this.get(actor, id);
  }

  /** Comp off: the applicant picks (or changes) the past day they worked, while the request waits. */
  async setWorkedOn(actor: Actor, id: string, date: string) {
    const row = await this.find(actor, id);
    if (row.person.id !== actor.id) throw this.forbidden('Only the applicant picks the day they worked.');
    if (row.type !== 'comp_off') throw this.conflict('Only a comp off has a day worked.');
    if (row.status !== 'pending' && row.status !== 'hr_approved') throw this.conflict('This application is no longer waiting for a decision.');
    if (!isDate(date)) throw this.invalid('Choose a real date.');
    if (date >= todayInKolkata()) throw this.invalid('Choose a day before today: the day you worked.');
    if (date >= row.from) throw this.invalid('Choose a day before the comp off.');
    if (date.slice(0, 7) !== row.from.slice(0, 7)) throw this.invalid('Choose a day in the same month as the comp off.');
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      // Locks the person, so one worked day cannot pay for two comp offs.
      await client.query('select id from users where id = $1 for update', [actor.id]);
      const used = await client.query(
        `select 1 from leaves where person_id = $1 and type = 'comp_off' and worked_on = $2::date and id <> $3
           and status in ('pending', 'hr_approved', 'approved') limit 1`,
        [actor.id, date, id],
      );
      if (used.rowCount) throw this.conflict('That day already pays for another comp off. Choose another day.');
      const result = await client.query(
        `with changed as (
           update leaves set worked_on = $3::date, updated_at = now()
           where id = $1 and person_id = $2 and type = 'comp_off' and status in ('pending', 'hr_approved')
           returning id
         )
         insert into leave_activity_log (leave_id, actor_id, action, note) select id, $2, 'worked_on', $3 from changed returning leave_id`,
        [id, actor.id, date],
      );
      if (!result.rowCount) throw this.conflict('This application is no longer waiting for a decision.');
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    return this.get(actor, id);
  }

  /** L3, L8, L10, L11: everyone applies for their own leave only; HR decides, and admin alone for HR's own. */
  async apply(actor: Actor, input: ApplyLeaveDto) {
    const today = todayInKolkata();
    const half = input.half ?? 'full';
    if (!isDate(input.from) || !isDate(input.to)) throw this.invalid('Choose real dates.');
    if (input.to < input.from) throw this.invalid('The To date is before the From date.');
    if (input.from < addDays(today, -MAX_BACK_DAYS)) throw this.invalid('An off day can start at most 7 days back.');
    if (input.from > addDays(today, MAX_AHEAD_DAYS)) throw this.invalid('An off day can be applied for at most 30 days in advance.');
    if (daysBetween(input.from, input.to) >= MAX_LENGTH_DAYS) throw this.invalid('Apply for at most 60 days at a time.');
    if (half !== 'full' && input.from !== input.to) throw this.invalid('A half day is for a single day.');
    if (!REASON_OPTIONAL.includes(input.type) && !input.reason) throw this.invalid('Write the reason for the off day.');
    if (input.type === 'comp_off' && input.from !== input.to) throw this.invalid('A comp off is for a single day, for one day you worked.');
    const settings = await this.settings();
    if (!settings.leaveTypes.includes(input.type)) throw this.invalid('That type is not available. Choose another.');
    if (settings.noticeDays > 0 && !NOTICE_EXEMPT.includes(input.type) && input.from < addDays(today, settings.noticeDays)) {
      throw this.invalid(
        `Apply at least ${settings.noticeDays} day${settings.noticeDays === 1 ? '' : 's'} before this off day starts. Sick and emergency leave need no notice.`,
      );
    }

    const personId = actor.id;

    const client = await this.pool.connect();
    try {
      await client.query('begin');
      // Locks the person, so two applications for them cannot both pass the overlap check (L10).
      await client.query('select id from users where id = $1 for update', [personId]);
      // Cluster managers and HR have no salon of their own (HR's salonIds is every salon).
      const salonId = actor.role === 'cluster' || actor.role === 'hr' ? null : (actor.salonIds[0] ?? null);
      // HR's own request starts past the HR step, waiting for admin.
      const status: LeaveStatus = actor.role === 'hr' ? 'hr_approved' : 'pending';
      const clash = await client.query<{ from: string; to: string }>(
        `select from_date::text as "from", to_date::text as "to" from leaves
         where person_id = $1 and status in ('pending', 'hr_approved', 'approved') and from_date <= $3::date and to_date >= $2::date
         order by from_date limit 1`,
        [personId, input.from, input.to],
      );
      if (clash.rows[0]) {
        const { from, to } = clash.rows[0];
        throw new HttpException(
          {
            code: ErrorCodes.CONFLICT,
            message: `An off day is already applied for ${from === to ? from : `${from} to ${to}`}.`,
            details: { from, to },
          },
          HttpStatus.CONFLICT,
        );
      }
      // Casual leave per month (admin's policy): waiting and approved ones count; rejected and cancelled free the place.
      if (input.type === 'casual' && settings.casualPerMonth > 0) {
        const month = input.from.slice(0, 7);
        const used = await client.query<{ n: number }>(
          `select count(*)::int as n from leaves
           where person_id = $1 and type = 'casual' and status in ('pending', 'hr_approved', 'approved')
             and to_char(from_date, 'YYYY-MM') = $2`,
          [personId, month],
        );
        if (used.rows[0]!.n >= settings.casualPerMonth) {
          const name = new Date(`${month}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
          const limit = settings.casualPerMonth;
          throw new HttpException(
            {
              code: ErrorCodes.CONFLICT,
              message: `You can apply for ${limit} casual leave${limit === 1 ? '' : 's'} a month, and ${name} already has ${used.rows[0]!.n}. A rejected or cancelled one frees the place.`,
              details: { month, limit, used: used.rows[0]!.n },
            },
            HttpStatus.CONFLICT,
          );
        }
      }
      const id = randomUUID();
      await client.query(
        `with made as (
           insert into leaves (id, person_id, applied_by, salon_id, type, from_date, to_date, half, reason, status)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           returning id
         )
         insert into leave_activity_log (leave_id, actor_id, action, note)
         select id, $3, 'applied', null from made`,
        [id, personId, actor.id, salonId, input.type, input.from, input.to, half, input.reason ?? null, status],
      );
      await client.query('commit');
      return this.get(actor, id);
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * L5, L13: deciding, never on one's own leave. With admin approval on, HR decides a pending
   * application first (approving moves it to `hr_approved`), then admin decides it; HR's rejection
   * is final. With it off, HR or admin decides a pending one, and that is final. HR's own off days
   * are admin's alone under either setting.
   */
  async decide(actor: Actor, id: string, approve: boolean, note: string | undefined) {
    if (!approve && !note) {
      throw new HttpException(
        { code: ErrorCodes.COMMENT_REQUIRED, message: 'Write why it is not approved.', details: { message: ['Write why it is not approved.'] } },
        HttpStatus.BAD_REQUEST,
      );
    }
    const row = await this.find(actor, id);
    if (row.person.id === actor.id) throw this.forbidden('Nobody decides their own off day.');
    if (actor.role === 'hr' && adminOnly(row)) throw this.forbidden("Only admin decides HR's off days.");
    const settings = await this.settings();
    if (row.status !== 'pending' && row.status !== 'hr_approved') throw this.conflict('This application is no longer waiting for a decision.');
    if (actor.role === 'hr' && row.status !== 'pending') throw this.conflict('HR has already approved this; it is waiting for admin.');
    if (actor.role === 'admin' && row.status === 'pending' && settings.adminApproval && !adminOnly(row)) {
      throw this.conflict('This is waiting for HR. Admin decides after HR approves.');
    }
    if (approve && row.type === 'comp_off' && !row.workedOn) {
      throw this.invalid('Comp off is approved only once the applicant picks the day they worked.');
    }
    if (approve && !row.attachmentKey) {
      if (row.type === 'sick' && settings.sickReportRequired) {
        throw this.invalid('Sick leave is approved only with a medical certificate. Ask the applicant to submit it.');
      }
      if (row.type === 'emergency' && settings.emergencyProofRequired) {
        throw this.invalid('Emergency leave is approved only with proof attached. Ask the applicant to add it.');
      }
    }
    const hrStep = approve && actor.role === 'hr' && settings.adminApproval;
    const result = hrStep
      ? await this.pool.query(
          `with changed as (
             update leaves set status = 'hr_approved', hr_decided_by = $2, hr_decided_at = now(), hr_note = $3, updated_at = now()
             where id = $1 and status = 'pending' and person_id <> $2
             returning id
           )
           insert into leave_activity_log (leave_id, actor_id, action, note) select id, $2, 'hr_approved', $3 from changed returning leave_id`,
          [id, actor.id, note ?? null],
        )
      : await this.pool.query(
          `with changed as (
             update leaves set status = $3, decided_by = $2, decided_at = now(), decision_note = $4, updated_at = now()
             where id = $1 and status = $5 and person_id <> $2
             returning id
           )
           insert into leave_activity_log (leave_id, actor_id, action, note) select id, $2, $3, $4 from changed returning leave_id`,
          [id, actor.id, approve ? 'approved' : 'rejected', note ?? null, row.status],
        );
    if (!result.rowCount) throw this.conflict('This application changed. Reload and try again.');
    return this.get(actor, id);
  }

  /** L14: only the applicant cancels, while it waits and within the window. Decided leave is never cancelled; admin may delete it. */
  async cancel(actor: Actor, id: string, note: string | undefined) {
    const row = await this.find(actor, id);
    const own = row.person.id === actor.id || row.appliedBy.id === actor.id;
    if (row.status !== 'pending' && row.status !== 'hr_approved') {
      throw this.conflict(row.status === 'approved' ? 'An approved off day cannot be cancelled. Admin can delete it.' : 'This application is already closed.');
    }
    if (!own) throw this.forbidden('Only the applicant can cancel their request.');
    if (Date.now() >= new Date(row.createdAt).getTime() + CANCEL_WINDOW_MINUTES * 60_000) throw this.cancelLocked(actor);
    const from: LeaveStatus = row.status;
    const result = await this.pool.query(
      `with changed as (
         update leaves set status = 'cancelled', decided_by = $2, decided_at = now(),
                decision_note = coalesce($4, decision_note), updated_at = now()
         where id = $1 and status = $3
           -- The applicant's window, judged by the database clock in the statement itself.
           and clock_timestamp() < created_at + interval '${CANCEL_WINDOW_MINUTES} minutes'
         returning id
       )
       insert into leave_activity_log (leave_id, actor_id, action, note) select id, $2, 'cancelled', $4 from changed returning leave_id`,
      [id, actor.id, from, note ?? null],
    );
    if (!result.rowCount) {
      if ((await this.find(actor, id)).status === from) throw this.cancelLocked(actor);
      throw this.conflict('This application changed. Reload and try again.');
    }
    return this.get(actor, id);
  }

  /** After a rejection, from its first day: HR or admin marks whether the person was at work. Marked once; the mark is logged. */
  async markAttendance(actor: Actor, id: string, mark: AttendanceMark) {
    const row = await this.find(actor, id);
    if (actor.role === 'hr' && adminOnly(row)) throw this.forbidden("Only admin marks HR's off days.");
    if (row.status !== 'rejected') throw this.conflict('Only a rejected off day is marked onsite or unapproved leave.');
    if (!ATTENDANCE_TYPES.includes(row.type)) throw this.conflict('Only sick and emergency leave are marked onsite or unapproved leave.');
    if (row.from > todayInKolkata()) throw this.conflict('Mark it once the off day has started.');
    if (row.attendance) throw this.conflict(`Already marked ${row.attendance === 'onsite' ? 'onsite' : 'unapproved leave'}.`);
    const result = await this.pool.query(
      `with changed as (
         update leaves set attendance = $3, attendance_by = $2, attendance_at = now(), updated_at = now()
         where id = $1 and status = 'rejected' and attendance is null
         returning id
       )
       insert into leave_activity_log (leave_id, actor_id, action) select id, $2, $4 from changed returning leave_id`,
      [id, actor.id, mark, mark === 'onsite' ? 'onsite' : 'unapproved_leave'],
    );
    if (!result.rowCount) throw this.conflict('This application changed. Reload and try again.');
    return this.get(actor, id);
  }

  /** Admin, or HR when the policy allows it (never an HR person's): removes the off day for good, with its history and its file. */
  async remove(actor: Actor, id: string): Promise<{ id: string }> {
    if (actor.role === 'hr' && !(await this.settings()).hrCanDelete) throw this.forbidden('Only admin can delete off days.');
    const row = await this.find(actor, id);
    if (actor.role === 'hr' && adminOnly(row)) throw this.forbidden("Only admin can delete HR's off days.");
    const result = await this.pool.query<{ attachmentKey: string | null }>(
      'delete from leaves where id = $1 returning attachment_key as "attachmentKey"',
      [id],
    );
    const key = result.rows[0]?.attachmentKey;
    if (!result.rowCount) throw new HttpException({ code: ErrorCodes.NOT_FOUND, message: 'Off day request not found.' }, HttpStatus.NOT_FOUND);
    if (key) await this.deleteFileBestEffort(key);
    return { id };
  }

  private async deleteFileBestEffort(key: string): Promise<void> {
    try {
      await this.files.delete(key);
    } catch (error) {
      console.error('leave file cleanup failed', { key, error });
    }
  }

  private cancelLocked(actor: Actor): HttpException {
    return new HttpException(
      { code: ErrorCodes.RECORD_LOCKED, message: `A request can be cancelled only within ${CANCEL_WINDOW_MINUTES} minutes of sending it. Ask ${actor.role === 'hr' ? 'admin' : 'HR'}.` },
      HttpStatus.CONFLICT,
    );
  }

  /** The policies a leave's view depends on: who decides, and which documents are mandatory. */
  private async rules(): Promise<Rules> {
    const result = await this.pool.query<Rules>(
      `select admin_approval as "adminApproval", sick_report_required as "sickReportRequired",
              emergency_proof_required as "emergencyProofRequired"
       from leave_settings limit 1`,
    );
    return result.rows[0] ?? { adminApproval: true, sickReportRequired: false, emergencyProofRequired: false };
  }

  private async find(actor: Actor, id: string): Promise<Row> {
    const result = await this.pool.query<Row>(
      `${SELECT} where l.id = $4 and ${VISIBLE}`,
      [actor.role, actor.id, actor.salonIds, id],
    );
    const row = result.rows[0];
    if (!row) throw new HttpException({ code: ErrorCodes.NOT_FOUND, message: 'Off day request not found.' }, HttpStatus.NOT_FOUND);
    return row;
  }

  private async attachment(actor: Actor, key: string, name: string | undefined) {
    if (!key.startsWith(`leaves/${actor.id}/`) || key.includes('..')) throw this.invalid('That file does not belong to you.');
    if (!(await this.files.exists(key))) throw this.invalid('That uploaded file does not exist.');
    const stat = await this.files.stat(key);
    return {
      key,
      name: name || stat.metadata.originalname || key.split('/').pop() || 'attachment',
      size: stat.size,
      contentType: stat.contentType,
    };
  }

  private toLeave(actor: Actor, row: Row, rules: Rules): Leave {
    const { adminApproval } = rules;
    const waiting = row.status === 'pending' || row.status === 'hr_approved';
    // Onsite / unapproved leave: asked only of rejected sick and emergency leave, which are often rejected on the day itself.
    const markable = this.seesAllSalons(actor) && !(actor.role === 'hr' && adminOnly(row)) && row.status === 'rejected' && ATTENDANCE_TYPES.includes(row.type);
    const mandatory = (row.type === 'sick' && rules.sickReportRequired) || (row.type === 'emergency' && rules.emergencyProofRequired);
    const { attachmentKey, attachmentName, attachmentSize, attachmentContentType, decidedAt, hrDecidedAt, attendanceAt, createdAt, ...rest } = row;
    const own = row.person.id === actor.id || row.appliedBy.id === actor.id;
    return {
      ...rest,
      days: leaveDays(row.from, row.to, row.half),
      attachment: attachmentKey
        ? { name: attachmentName ?? 'attachment', size: attachmentSize ?? 0, contentType: attachmentContentType ?? 'application/octet-stream' }
        : null,
      decidedAt: decidedAt ? new Date(decidedAt).toISOString() : null,
      hrDecidedAt: hrDecidedAt ? new Date(hrDecidedAt).toISOString() : null,
      createdAt: new Date(createdAt).toISOString(),
      waitingForDocument: waiting && mandatory && !row.attachmentKey,
      waitingForWorkedDay: waiting && row.type === 'comp_off' && !row.workedOn,
      attendanceAt: attendanceAt ? new Date(attendanceAt).toISOString() : null,
      canMarkAttendance: markable && !row.attendance && row.from <= todayInKolkata(),
      attendanceOpensOn: markable ? row.from : null,
      cancellableUntil: new Date(new Date(createdAt).getTime() + CANCEL_WINDOW_MINUTES * 60_000).toISOString(),
      canDecide:
        row.person.id !== actor.id &&
        ((actor.role === 'hr' && row.status === 'pending' && !adminOnly(row)) ||
          (actor.role === 'admin' && (row.status === 'hr_approved' || (row.status === 'pending' && (!adminApproval || adminOnly(row)))))),
      canCancel:
        (row.status === 'pending' || row.status === 'hr_approved') && own && Date.now() < new Date(createdAt).getTime() + CANCEL_WINDOW_MINUTES * 60_000,
    };
  }

  /** Whose records the Staffs tab shows (L6): a salon manager their staff; a cluster manager their managers and staff; HR and admin everyone. */
  private peopleRoles(actor: Actor): string[] {
    if (this.seesAllSalons(actor)) return APPLICANT_ROLES;
    return actor.role === 'cluster' ? ['manager', 'staff'] : ['staff'];
  }

  /** The salons the Staffs tab is limited to; null = all. */
  private salonScope(actor: Actor): string[] | null {
    return this.seesAllSalons(actor) ? null : actor.salonIds;
  }

  private seesAllSalons(actor: Actor): boolean {
    return actor.role === 'admin' || actor.role === 'hr';
  }

  private invalid(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.VALIDATION, message, details: { message: [message] } }, HttpStatus.BAD_REQUEST);
  }

  private forbidden(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.FORBIDDEN, message }, HttpStatus.FORBIDDEN);
  }

  private outOfScope(): HttpException {
    return new HttpException({ code: ErrorCodes.OUT_OF_SCOPE, message: 'That person or salon is outside your scope.' }, HttpStatus.FORBIDDEN);
  }

  private conflict(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.CONFLICT, message }, HttpStatus.CONFLICT);
  }
}
