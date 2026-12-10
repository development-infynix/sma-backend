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
import type { ApplyLeaveDto, LeaveAttachDto, LeaveCalendarDto, LeaveSettingsDto, LeaveStatus, LeaveType, ListLeavesDto } from './leaves.dto.js';

const PAGE_SIZE = 20;
const MAX_BACK_DAYS = 7;
const MAX_AHEAD_DAYS = 180;
const MAX_LENGTH_DAYS = 60;
const FILE_LIMIT = 10 * 1024 * 1024;
/** Minutes the applicant can cancel their request after sending it, as Reports' edit window. */
export const CANCEL_WINDOW_MINUTES = 15;
/** Leave nobody can plan for: the prior notice does not apply. */
const NOTICE_EXEMPT: readonly string[] = ['sick', 'emergency'];

export type LeaveSettings = {
  noticeDays: number;
  noticeExempt: readonly string[];
  sickReportRequired: boolean;
  emergencyProofRequired: boolean;
  adminApproval: boolean;
  leaveTypes: LeaveType[];
  policies: Array<{ title: string; text: string }>;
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
  reason: string;
  attachment: { name: string; size: number; contentType: string; url?: string } | null;
  status: LeaveStatus;
  decidedBy: Named | null;
  decidedAt: string | null;
  decisionNote: string | null;
  /** The HR step when admin approves after HR. */
  hrDecidedBy: Named | null;
  hrDecidedAt: string | null;
  hrNote: string | null;
  createdAt: string;
  /** Until when the applicant may cancel their request (CANCEL_WINDOW_MINUTES after sending it). */
  cancellableUntil: string;
  canDecide: boolean;
  canCancel: boolean;
};

type Row = Omit<Leave, 'days' | 'attachment' | 'decidedAt' | 'hrDecidedAt' | 'createdAt' | 'cancellableUntil' | 'canDecide' | 'canCancel'> & {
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
  left join users h on h.id = l.hr_decided_by`;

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

/** Leave applications and their decisions (leave-module.md). */
@Injectable()
export class LeavesService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @InjectDisk(FILES_DISK) private readonly files: StorageDisk,
  ) {}

  /** A page of applications in view, with the tiles' counts, in one statement. */
  async list(actor: Actor, query: ListLeavesDto) {
    const status = query.status ?? 'all';
    const page = query.page ?? 1;
    const today = todayInKolkata();
    if (query.salonId && query.salonId !== 'none' && !this.seesAllSalons(actor) && !actor.salonIds.includes(query.salonId)) {
      throw this.outOfScope();
    }
    const result = await this.pool.query<{ items: Row[] | null; total: number; pending: number; onLeaveToday: number; approvedThisMonth: number }>(
      `with visible as (
         ${SELECT}
         where ${VISIBLE}
       ),
       chosen as (
         select * from visible v
         where ($4 = 'all' or v.status = $4)
           and ($5::text is null or ($5 = 'none' and v.salon is null) or (v.salon->>'id') = $5)
           and ($6::text is null
                or ($6 = 'true' and ((v.person->>'id') = $2 or (v."appliedBy"->>'id') = $2))
                or ($6 = 'false' and (v.person->>'id') <> $2))
           and ($9::text is null or (v."from" <= $9 || '-31' and v."to" >= $9 || '-01'))
       )
       select
         (select json_agg(c order by
                   case when $4 = 'pending' then c."from" end asc,
                   case when $4 <> 'pending' then c."createdAt" end desc, c.id)
          from (select * from chosen
                order by case when $4 = 'pending' then "from" end asc,
                         case when $4 <> 'pending' then "createdAt" end desc, id
                limit ${PAGE_SIZE} offset $7) c) as items,
         (select count(*)::int from chosen) as total,
         (select count(*)::int from visible where status = 'pending') as pending,
         (select count(*)::int from visible where status = 'approved' and "from" <= $8 and "to" >= $8) as "onLeaveToday",
         (select count(*)::int from visible where status = 'approved' and left("from", 7) = left($8, 7)) as "approvedThisMonth"`,
      [actor.role, actor.id, actor.salonIds, status, query.salonId ?? null, query.mine ?? null, (page - 1) * PAGE_SIZE, today, query.month ?? null],
    );
    const row = result.rows[0]!;
    const adminApproval = await this.adminApproval();
    return {
      items: (row.items ?? []).map((item) => this.toLeave(actor, item, adminApproval)),
      page,
      total: row.total,
      hasMore: page * PAGE_SIZE < row.total,
      counts: { pending: row.pending, onLeaveToday: row.onLeaveToday, approvedThisMonth: row.approvedThisMonth },
    };
  }

  /** One application, with a signed link to its attachment. */
  async get(actor: Actor, id: string) {
    const row = await this.find(actor, id);
    const leave = this.toLeave(actor, row, await this.adminApproval());
    if (row.attachmentKey) {
      leave.attachment = {
        ...leave.attachment!,
        url: await this.files.signedUrl(row.attachmentKey, {
          expiresIn: '15m',
          filename: row.attachmentName ?? undefined,
          disposition: 'attachment',
        }),
      };
    }
    return leave;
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

  /** Who is away (approved or pending) between two dates, at most 62 days apart. */
  async calendar(actor: Actor, query: LeaveCalendarDto) {
    if (!isDate(query.from) || !isDate(query.to)) throw this.invalid('Choose real dates.');
    if (query.to < query.from || daysBetween(query.from, query.to) > 62) throw this.invalid('Choose at most 62 days.');
    if (query.salonId && !this.seesAllSalons(actor) && !actor.salonIds.includes(query.salonId)) throw this.outOfScope();
    const result = await this.pool.query<Row>(
      `${SELECT}
       where ${VISIBLE}
         and l.status in ('pending', 'hr_approved', 'approved')
         and l.from_date <= $5::date and l.to_date >= $4::date
         and ($6::text is null or l.salon_id = $6)
       order by l.from_date, p.name
       limit 2000`,
      [actor.role, actor.id, actor.salonIds, query.from, query.to, query.salonId ?? null],
    );
    const adminApproval = await this.adminApproval();
    return result.rows.map((row) => this.toLeave(actor, row, adminApproval));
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
      `select s.notice_days as "noticeDays", s.sick_report_required as "sickReportRequired", s.emergency_proof_required as "emergencyProofRequired", s.admin_approval as "adminApproval", s.leave_types as "leaveTypes",
              s.policies, s.updated_at as "updatedAt", u.name as "updatedBy"
       from leave_settings s left join users u on u.id = s.updated_by limit 1`,
    );
    const row = result.rows[0];
    return {
      noticeDays: row?.noticeDays ?? 0,
      noticeExempt: NOTICE_EXEMPT,
      sickReportRequired: row?.sickReportRequired ?? false,
      emergencyProofRequired: row?.emergencyProofRequired ?? false,
      adminApproval: row?.adminApproval ?? true,
      leaveTypes: row?.leaveTypes ?? [...LEAVE_TYPES],
      policies: row?.policies ?? [],
      updatedAt: row?.updatedAt ? new Date(row.updatedAt).toISOString() : null,
      updatedBy: row?.updatedBy ?? null,
    };
  }

  async saveSettings(actor: Actor, input: LeaveSettingsDto): Promise<LeaveSettings> {
    const types = LEAVE_TYPES.filter((type) => input.leaveTypes.includes(type));
    await this.pool.query(
      `insert into leave_settings (id, notice_days, sick_report_required, emergency_proof_required, admin_approval, leave_types, policies, updated_by, updated_at)
       values (true, $1, $2, $6, $7, $3, $4::jsonb, $5, now())
       on conflict (id) do update set notice_days = excluded.notice_days, sick_report_required = excluded.sick_report_required,
         emergency_proof_required = excluded.emergency_proof_required, admin_approval = excluded.admin_approval,
         leave_types = excluded.leave_types, policies = excluded.policies, updated_by = excluded.updated_by, updated_at = now()`,
      [input.noticeDays, input.sickReportRequired, types, JSON.stringify(input.policies.map(({ title, text }) => ({ title, text }))), actor.id, input.emergencyProofRequired, input.adminApproval],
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
    return this.get(actor, id);
  }

  /** L3, L8, L10, L11: everyone applies for their own leave only; HR decides. */
  async apply(actor: Actor, input: ApplyLeaveDto) {
    const today = todayInKolkata();
    const half = input.half ?? 'full';
    if (!isDate(input.from) || !isDate(input.to)) throw this.invalid('Choose real dates.');
    if (input.to < input.from) throw this.invalid('The To date is before the From date.');
    if (input.from < addDays(today, -MAX_BACK_DAYS)) throw this.invalid('Leave can start at most 7 days back.');
    if (input.from > addDays(today, MAX_AHEAD_DAYS)) throw this.invalid('Leave can start at most 180 days ahead.');
    if (daysBetween(input.from, input.to) >= MAX_LENGTH_DAYS) throw this.invalid('Apply for at most 60 days at a time.');
    if (half !== 'full' && input.from !== input.to) throw this.invalid('A half day is for a single day.');
    const settings = await this.settings();
    if (!settings.leaveTypes.includes(input.type)) throw this.invalid('That leave type is not available. Choose another.');
    if (settings.noticeDays > 0 && !NOTICE_EXEMPT.includes(input.type) && input.from < addDays(today, settings.noticeDays)) {
      throw this.invalid(
        `Apply at least ${settings.noticeDays} day${settings.noticeDays === 1 ? '' : 's'} before this leave starts. Sick and emergency leave need no notice.`,
      );
    }

    const personId = actor.id;

    const client = await this.pool.connect();
    try {
      await client.query('begin');
      // Locks the person, so two applications for them cannot both pass the overlap check (L10).
      await client.query('select id from users where id = $1 for update', [personId]);
      const salonId = actor.role === 'cluster' ? null : (actor.salonIds[0] ?? null);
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
            message: `Leave is already applied for ${from === to ? from : `${from} to ${to}`}.`,
            details: { from, to },
          },
          HttpStatus.CONFLICT,
        );
      }
      const id = randomUUID();
      await client.query(
        `with made as (
           insert into leaves (id, person_id, applied_by, salon_id, type, from_date, to_date, half, reason)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           returning id
         )
         insert into leave_activity_log (leave_id, actor_id, action, note)
         select id, $3, 'applied', null from made`,
        [id, personId, actor.id, salonId, input.type, input.from, input.to, half, input.reason],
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
   * is final. With it off, HR or admin decides a pending one, and that is final.
   */
  async decide(actor: Actor, id: string, approve: boolean, note: string | undefined) {
    if (!approve && !note) {
      throw new HttpException(
        { code: ErrorCodes.COMMENT_REQUIRED, message: 'Write why it is not approved.', details: { message: ['Write why it is not approved.'] } },
        HttpStatus.BAD_REQUEST,
      );
    }
    const row = await this.find(actor, id);
    if (row.person.id === actor.id) throw this.forbidden('Nobody decides their own leave.');
    const settings = await this.settings();
    if (row.status !== 'pending' && row.status !== 'hr_approved') throw this.conflict('This application is no longer waiting for a decision.');
    if (actor.role === 'hr' && row.status !== 'pending') throw this.conflict('HR has already approved this; it is waiting for admin.');
    if (actor.role === 'admin' && row.status === 'pending' && settings.adminApproval) {
      throw this.conflict('This is waiting for HR. Admin decides after HR approves.');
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
      throw this.conflict(row.status === 'approved' ? 'Approved leave cannot be cancelled. Admin can delete it.' : 'This application is already closed.');
    }
    if (!own) throw this.forbidden('Only the applicant can cancel their request.');
    if (Date.now() >= new Date(row.createdAt).getTime() + CANCEL_WINDOW_MINUTES * 60_000) throw this.cancelLocked();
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
      if ((await this.find(actor, id)).status === from) throw this.cancelLocked();
      throw this.conflict('This application changed. Reload and try again.');
    }
    return this.get(actor, id);
  }

  /** Admin only: removes the application for good, with its history and its file. */
  async remove(actor: Actor, id: string): Promise<{ id: string }> {
    await this.find(actor, id);
    const result = await this.pool.query<{ attachmentKey: string | null }>(
      'delete from leaves where id = $1 returning attachment_key as "attachmentKey"',
      [id],
    );
    const key = result.rows[0]?.attachmentKey;
    if (!result.rowCount) throw new HttpException({ code: ErrorCodes.NOT_FOUND, message: 'Leave application not found.' }, HttpStatus.NOT_FOUND);
    if (key) {
      try {
        await this.files.delete(key);
      } catch (error) {
        console.error('leave file cleanup failed', { key, error });
      }
    }
    return { id };
  }

  private cancelLocked(): HttpException {
    return new HttpException(
      { code: ErrorCodes.RECORD_LOCKED, message: `A request can be cancelled only within ${CANCEL_WINDOW_MINUTES} minutes of sending it. Ask HR.` },
      HttpStatus.CONFLICT,
    );
  }

  private async adminApproval(): Promise<boolean> {
    const result = await this.pool.query<{ on: boolean }>('select admin_approval as on from leave_settings limit 1');
    return result.rows[0]?.on ?? true;
  }

  private async find(actor: Actor, id: string): Promise<Row> {
    const result = await this.pool.query<Row>(
      `${SELECT} where l.id = $4 and ${VISIBLE}`,
      [actor.role, actor.id, actor.salonIds, id],
    );
    const row = result.rows[0];
    if (!row) throw new HttpException({ code: ErrorCodes.NOT_FOUND, message: 'Leave application not found.' }, HttpStatus.NOT_FOUND);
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

  private toLeave(actor: Actor, row: Row, adminApproval: boolean): Leave {
    const { attachmentKey, attachmentName, attachmentSize, attachmentContentType, decidedAt, hrDecidedAt, createdAt, ...rest } = row;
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
      cancellableUntil: new Date(new Date(createdAt).getTime() + CANCEL_WINDOW_MINUTES * 60_000).toISOString(),
      canDecide:
        row.person.id !== actor.id &&
        ((actor.role === 'hr' && row.status === 'pending') ||
          (actor.role === 'admin' && (row.status === 'hr_approved' || (row.status === 'pending' && !adminApproval)))),
      canCancel:
        (row.status === 'pending' || row.status === 'hr_approved') && own && Date.now() < new Date(createdAt).getTime() + CANCEL_WINDOW_MINUTES * 60_000,
    };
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
