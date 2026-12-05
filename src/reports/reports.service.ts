import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { InjectDisk, type StorageDisk } from '@nestjs/storage';
import type { Pool } from 'pg';
import type { Actor } from '../auth/actor.js';
import { isDayOff, latestDaysOff, writeDaysOff } from '../checklists/checklists.service.js';
import { ErrorCodes } from '../common/codes.js';
import { isDate, todayInKolkata } from '../common/dates.js';
import { PG_POOL } from '../db/tokens.js';
import type { AttachmentMode } from './reports.dto.js';
import { chainSetting, parseChain, type ChainLevel } from './chain.js';
import { FILES_DISK } from '../storage/storage.options.js';

/** Minutes the author can edit or delete a report after submitting it (D15). */
export const EDIT_WINDOW_MINUTES = 15;
export const DUE_TIME = 'report_due_time';
export const DISABLE_LATE_SUBMISSION = 'report_disable_late_submission';
const PAGE_SIZE = 100;

export type Report = {
  id: string;
  date: string;
  reports: string[];
  createdBy: string | null;
  createdByName: string | null;
  createdByRole: string | null;
  salonId: string | null;
  salonName: string | null;
  submittedAt: string;
  editedAt: string | null;
  late: boolean;
  /** The caller may edit it (their own, within the window, by the database clock). */
  editable: boolean;
  /** The author may delete it within the edit window. */
  deletable: boolean;
  editableUntil: string;
  attachment:
    | { type: 'url'; url: string }
    | { type: 'file'; url: string; name: string; size: number; contentType: string }
    | null;
  chain: Array<{ level: ChainLevel; position: number; skipped: boolean; approvedAt: string | null; approvedBy: string | null }>;
};

type Row = Omit<Report, 'attachment' | 'submittedAt' | 'editedAt' | 'editableUntil'> & {
  submittedAt: Date;
  editedAt: Date | null;
  editableUntil: Date;
  attachmentType: string | null;
  attachmentUrl: string | null;
  attachmentKey: string | null;
  attachmentName: string | null;
  attachmentSize: number | null;
  attachmentContentType: string | null;
  chain: Array<{ level: ChainLevel; position: number; skipped: boolean; approvedAt: string | null; approvedBy: string | null }>;
};

/** One column list for every read and write ($1 is the caller's id), so a write returns the whole report. */
const COLUMNS = `r.id, r.report_date::text as date, r.reports, r.created_by as "createdBy",
       u.name as "createdByName", u.role as "createdByRole", r.salon_id as "salonId", s.name as "salonName",
       r.submitted_at as "submittedAt", r.edited_at as "editedAt",
       r.submitted_at + interval '${EDIT_WINDOW_MINUTES} minutes' as "editableUntil",
       (r.created_by = $1::text and statement_timestamp() < r.submitted_at + interval '${EDIT_WINDOW_MINUTES} minutes') as editable,
       (r.created_by = $1::text and statement_timestamp() < r.submitted_at + interval '${EDIT_WINDOW_MINUTES} minutes') as deletable,
       coalesce(r.submitted_at > ((r.report_date + nullif((select value from settings where key = '${DUE_TIME}'), '')::time)
                                   at time zone 'Asia/Kolkata'), false) as late,
       r.attachment_type as "attachmentType", r.attachment_url as "attachmentUrl",
       r.attachment_key as "attachmentKey", r.attachment_name as "attachmentName",
       r.attachment_size as "attachmentSize", r.attachment_content_type as "attachmentContentType",
       coalesce((select json_agg(json_build_object(
         'level', rs.level, 'position', rs.position, 'skipped', rs.skipped,
         'approvedAt', rs.approved_at, 'approvedBy', au.name
       ) order by rs.position) from report_steps rs left join users au on au.id = rs.approved_by
       where rs.report_id = r.id), '[]'::json) as chain`;
const JOINS = `left join users u on u.id = r.created_by
       left join salons s on s.id = r.salon_id`;

/**
 * Who sees a report (D11, down the chain): admin everyone; a cluster manager their salons' staff and
 * salon managers; a salon manager their salon's staff; everyone their own. $1 caller id, $2 role, $3 salons.
 */
const VISIBLE = `($2::text = 'admin'
        or r.created_by = $1
        or ($2 = 'cluster' and r.salon_id = any($3::text[]) and u.role in ('staff', 'manager'))
        or ($2 = 'manager' and r.salon_id = any($3::text[]) and u.role = 'staff'))`;

/** Daily work reports (reports-plan.md). Phase 1: filing, reading, editing, deleting, settings. */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @InjectDisk(FILES_DISK) private readonly files: StorageDisk,
  ) {}

  async list(
    actor: Actor,
    query: { page?: number; limit?: number; date?: string; userId?: string; salonId?: string },
  ): Promise<{ items: Report[]; total: number; page: number; limit: number }> {
    if (query.date && !isDate(query.date)) throw this.invalid('Use a real date (YYYY-MM-DD).');
    const page = query.page ?? 1;
    const limit = query.limit ?? PAGE_SIZE;
    const result = await this.pool.query<Row & { total: string }>(
      `select ${COLUMNS}, count(*) over () as total
       from reports r
       ${JOINS}
       where ${VISIBLE}
         and ($4::date is null or r.report_date = $4::date)
         and ($5::text is null or r.created_by = $5)
         and ($6::text is null or r.salon_id = $6)
       order by r.report_date desc, r.submitted_at desc, r.id
       limit $7 offset $8`,
      [actor.id, actor.role, actor.salonIds, query.date ?? null, query.userId ?? null, query.salonId ?? null, limit, (page - 1) * limit],
    );
    const items = await Promise.all(result.rows.map((row) => this.toReport(row)));
    return { items, total: Number(result.rows[0]?.total ?? 0), page, limit };
  }

  async get(actor: Actor, id: string): Promise<Report> {
    const result = await this.pool.query<Row>(
      `select ${COLUMNS} from reports r ${JOINS} where r.id = $4::text and ${VISIBLE}`,
      [actor.id, actor.role, actor.salonIds, id],
    );
    const row = result.rows[0];
    if (!row) throw this.notFound();
    return this.toReport(row);
  }

  /** Today's report, by the person themselves (D14); admin files none (D16). */
  async create(actor: Actor, input: {
    date?: string;
    reports: string[];
    attachmentMode?: AttachmentMode;
    attachmentUrl?: string;
    attachmentKey?: string;
    attachmentName?: string;
  }): Promise<Report> {
    if (actor.role === 'admin') throw this.forbidden('Admin does not file reports.');
    const works = cleanWorks(input.reports);
    const link = await this.attachmentFor(actor, input.attachmentMode ?? 'none', input.attachmentUrl, input.attachmentKey, input.attachmentName, false);
    const today = todayInKolkata();
    const reportDate = input.date ?? today;
    if (!isDate(reportDate)) throw this.invalid('Use a real date (YYYY-MM-DD).');
    if (reportDate !== today) throw this.invalid('Reports can only be filed for today.');
    if (await isDayOff(this.pool, today)) throw this.offDay();
    const setting = chainSetting(actor.role);
    if (!setting) throw this.forbidden('Admin does not file reports.');
    const chainRow = await this.pool.query<{ chain: string | null; approvalsEnabled: boolean }>(
      `select (select value from settings where key = $1) as chain,
              coalesce((select value = 'true' from settings where key = 'report_approvals_enabled'), true) as "approvalsEnabled"`,
      [setting],
    );
    const chain = chainRow.rows[0]?.approvalsEnabled === false
      ? []
      : parseChain(actor.role, chainRow.rows[0]?.chain ?? (actor.role === 'staff'
        ? 'manager,cluster,admin'
        : actor.role === 'manager'
          ? 'cluster,admin'
          : 'admin'));
    // The salon it is filed for, kept as it was: staff and salon managers have one; a cluster manager none.
    const salonId = actor.role === 'cluster' ? null : (actor.salonIds[0] ?? null);
    const allocation = salonId ? await this.pool.query<{ managerId: string | null; clusterId: string | null }>(
      'select manager_id as "managerId", cluster_id as "clusterId" from salons where id = $1',
      [salonId],
    ) : null;
    const salon = allocation?.rows[0];
    const skipped = chain.map((level) => level === 'manager'
      ? !salon?.managerId
      : level === 'cluster'
        ? !salon?.clusterId
        : false);
    const id = randomUUID();
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const inserted = await client.query(
        `insert into reports (id, report_date, reports, created_by, salon_id, submitted_at,
             attachment_type, attachment_url, attachment_key, attachment_name, attachment_size, attachment_content_type)
         select $2::text, $3::date, $4::jsonb, $1::text, $5::text, statement_timestamp(),
             $6::text, $7::text, $8::text, $9::text, $10::int, $11::text
         where not (
           coalesce((select value = 'true' from settings where key = '${DISABLE_LATE_SUBMISSION}'), false)
           and coalesce(statement_timestamp() > (
             ($3::date + nullif((select value from settings where key = '${DUE_TIME}'), '')::time)
             at time zone 'Asia/Kolkata'
           ), false)
         )`,
        [actor.id, id, reportDate, JSON.stringify(works), salonId, link.type, link.url,
          link.key, link.name, link.size, link.contentType],
      );
      if (!inserted.rowCount) throw this.invalid('The report submission deadline has passed.');
      await client.query(
        `insert into report_steps (report_id, level, position, skipped)
         select $1::text, level, position, skipped
         from unnest($2::text[], $3::smallint[], $4::boolean[]) as step(level, position, skipped)`,
        [id, chain, chain.map((_, index) => index + 1), skipped],
      );
      const result = await client.query<Row>(
        `select ${COLUMNS} from reports r ${JOINS} where r.id = $2::text`,
        [actor.id, id],
      );
      await client.query('commit');
      return this.toReport(result.rows[0]!);
    } catch (error) {
      await client.query('rollback');
      if ((error as { code?: string }).code === '23505') {
        throw new HttpException({ code: ErrorCodes.CONFLICT, message: "You have already filed today's report." }, HttpStatus.CONFLICT);
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /** Only the author, within the window, judged by the database clock in the statement itself (D10, D15). */
  async update(
    actor: Actor,
    id: string,
    input: {
      date?: string;
      reports: string[];
      attachmentMode?: AttachmentMode;
      attachmentUrl?: string;
      attachmentKey?: string;
      attachmentName?: string;
    },
  ): Promise<Report> {
    const works = cleanWorks(input.reports);
    const link = await this.attachmentFor(actor, input.attachmentMode ?? 'keep', input.attachmentUrl, input.attachmentKey, input.attachmentName, true);
    let oldKey: string | null = null;
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const old = await client.query<{
        reportDate: string;
        reports: string[];
        attachmentType: string | null;
        attachmentUrl: string | null;
        attachmentKey: string | null;
        attachmentName: string | null;
        attachmentSize: number | null;
        attachmentContentType: string | null;
      }>(
        `select report_date::text as "reportDate", reports, attachment_type as "attachmentType", attachment_url as "attachmentUrl",
                attachment_key as "attachmentKey", attachment_name as "attachmentName",
                attachment_size as "attachmentSize", attachment_content_type as "attachmentContentType"
         from reports
         where id = $1 and created_by = $2
           and clock_timestamp() < submitted_at + interval '${EDIT_WINDOW_MINUTES} minutes'
         for update`,
        [id, actor.id],
      );
      if (!old.rows[0]) {
        await client.query('rollback');
        await this.whyNot(actor, id);
      }
      const before = old.rows[0]!;
      if (input.date !== undefined && (!isDate(input.date) || input.date !== before.reportDate)) {
        throw this.invalid('The report date cannot be changed.');
      }
      oldKey = before.attachmentKey;
      const attachmentChanged = link.change
        && (before.attachmentType !== link.type
          || before.attachmentUrl !== link.url
          || before.attachmentKey !== link.key);
      const changed = JSON.stringify(before.reports) !== JSON.stringify(works) || attachmentChanged;
      const result = await client.query<Row>(
        `with saved as (
           update reports r
           set reports = $3::jsonb,
               attachment_type = case when $4 then $5::text else r.attachment_type end,
               attachment_url = case when $4 then $6::text else r.attachment_url end,
               attachment_key = case when $4 then $7::text else r.attachment_key end,
               attachment_name = case when $4 then $8::text else r.attachment_name end,
               attachment_size = case when $4 then $9::int else r.attachment_size end,
               attachment_content_type = case when $4 then $10::text else r.attachment_content_type end,
               updated_at = now(),
               edited_at = case
                 when r.reports is distinct from $3::jsonb
                   or ($4 and (r.attachment_type is distinct from $5::text
                     or r.attachment_url is distinct from $6::text
                     or r.attachment_key is distinct from $7::text))
                 then now() else r.edited_at end
           where r.id = $2 and r.created_by = $1
             and clock_timestamp() < r.submitted_at + interval '${EDIT_WINDOW_MINUTES} minutes'
           returning r.*
         )
         select ${COLUMNS} from saved r ${JOINS}`,
        [actor.id, id, JSON.stringify(works), link.change, link.type, link.url,
          link.key, link.name, link.size, link.contentType],
      );
      if (!result.rows[0]) {
        await client.query('rollback');
        await this.whyNot(actor, id);
      }
      // Clear approvals only when the saved report actually changed.
      if (changed) {
        await client.query(
          `update report_steps set approved_at = null, approved_by = null
           where report_id = $1`,
          [id],
        );
      }
      const refreshed = await client.query<Row>(
        `select ${COLUMNS} from reports r ${JOINS} where r.id = $2::text and r.created_by = $1::text`,
        [actor.id, id],
      );
      await client.query('commit');
      if (changed && oldKey && oldKey !== link.key) await this.deleteFileBestEffort(oldKey);
      return this.toReport(refreshed.rows[0]!);
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  async remove(actor: Actor, id: string): Promise<{ id: string }> {
    const result = await this.pool.query<{ attachmentKey: string | null }>(
      `delete from reports where id = $1 and created_by = $2
         and clock_timestamp() < submitted_at + interval '${EDIT_WINDOW_MINUTES} minutes'
       returning attachment_key as "attachmentKey"`,
      [id, actor.id],
    );
    if (!result.rowCount) await this.whyNot(actor, id);
    const key = result.rows[0]?.attachmentKey;
    if (key) await this.deleteFileBestEffort(key);
    return { id };
  }

  async settings(actor: Actor) {
    const today = todayInKolkata();
    const result = await this.pool.query<{
      due: string | null;
      submitted: boolean;
      disableLateSubmission: boolean;
      approvalsEnabled: boolean;
      chainStaff: string;
      chainManager: string;
      chainCluster: string;
    }>(
      `select nullif((select value from settings where key = '${DUE_TIME}'), '') as due,
              coalesce((select value = 'true' from settings where key = '${DISABLE_LATE_SUBMISSION}'), false) as "disableLateSubmission",
              exists (select 1 from reports where created_by = $1 and report_date = $2) as submitted,
              coalesce((select value = 'true' from settings where key = 'report_approvals_enabled'), true) as "approvalsEnabled",
              (select value from settings where key = 'report_chain_staff') as "chainStaff",
              (select value from settings where key = 'report_chain_manager') as "chainManager",
              (select value from settings where key = 'report_chain_cluster') as "chainCluster"`,
      [actor.id, today],
    );
    const row = result.rows[0]!;
    return {
      dueTime: row.due,
      disableLateSubmission: row.disableLateSubmission,
      approvalsEnabled: row.approvalsEnabled,
      chainStaff: row.chainStaff,
      chainManager: row.chainManager,
      chainCluster: row.chainCluster,
      chains: {
        staff: row.chainStaff,
        manager: row.chainManager,
        cluster: row.chainCluster,
      },
      daysOff: await latestDaysOff(this.pool),
      today,
      todayIsOffDay: await isDayOff(this.pool, today),
      submittedToday: row.submitted,
      editWindowMinutes: EDIT_WINDOW_MINUTES,
    };
  }

  /** Admin: the due time and the shared days off (written to the checklist's dated table, from tomorrow). */
  async saveSettings(actor: Actor, input: {
    approvalsEnabled?: boolean;
    disableLateSubmission?: boolean;
    dueTime?: string | null;
    daysOff?: number[];
    chainStaff?: string;
    chainManager?: string;
    chainCluster?: string;
    reportChainStaff?: string;
    reportChainManager?: string;
    reportChainCluster?: string;
  }) {
    const chainStaff = input.reportChainStaff ?? input.chainStaff;
    const chainManager = input.reportChainManager ?? input.chainManager;
    const chainCluster = input.reportChainCluster ?? input.chainCluster;
    if (chainStaff !== undefined) parseChain('staff', chainStaff);
    if (chainManager !== undefined) parseChain('manager', chainManager);
    if (chainCluster !== undefined) parseChain('cluster', chainCluster);
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      if (input.approvalsEnabled !== undefined) {
        await client.query(
          `insert into settings (key, value) values ('report_approvals_enabled', $1)
           on conflict (key) do update set value = excluded.value`,
          [String(input.approvalsEnabled)],
        );
      }
      if (input.disableLateSubmission !== undefined) {
        await client.query(
          `insert into settings (key, value) values ('${DISABLE_LATE_SUBMISSION}', $1)
           on conflict (key) do update set value = excluded.value`,
          [String(input.disableLateSubmission)],
        );
      }
      if (input.dueTime !== undefined) {
        await client.query(
          `insert into settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`,
          [DUE_TIME, input.dueTime ?? ''],
        );
      }
      for (const [key, value] of [
        ['report_chain_staff', chainStaff],
        ['report_chain_manager', chainManager],
        ['report_chain_cluster', chainCluster],
      ] as const) {
        if (value !== undefined) {
          await client.query(
            `insert into settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`,
            [key, value],
          );
        }
      }
      if (input.daysOff !== undefined) await writeDaysOff(client, input.daysOff);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    return this.settings(actor);
  }

  /** The person filter: people whose reports the caller can see, searched on the server. */
  async people(actor: Actor, query: { q?: string; limit?: number; selected?: string }) {
    if (actor.role === 'staff') throw this.forbidden('Staff see only their own reports.');
    const limit = query.limit ?? 20;
    const search = query.q?.trim() ? `%${query.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const result = await this.pool.query<{ id: string; name: string; role: string }>(
      `with visible as (
         select u.id, u.name, u.role
         from users u
         left join salons ms on ms.manager_id = u.id and ms.archived = false
         where u.role <> 'admin'
           and (
             $1 = 'admin'
             or u.id = $2
             or ($1 = 'cluster' and ((u.role = 'staff' and u.salon_id = any($3::text[]))
                                     or (u.role = 'manager' and ms.id = any($3::text[]))))
             or ($1 = 'manager' and u.role = 'staff' and u.salon_id = any($3::text[]))
           )
         group by u.id, u.name, u.role
       )
       (select id, name, role from visible where id = $6)
       union
       (select id, name, role from visible where $4::text is null or name ilike $4 order by name limit $5)
       order by name
       limit $5`,
      [actor.role, actor.id, actor.salonIds, search, limit, query.selected ?? null],
    );
    return result.rows;
  }

  /** Approve the next snapped tier, in scope and in database-clock order. */
  async approve(actor: Actor, id: string): Promise<Report> {
    if (actor.role === 'staff') throw this.forbidden('Staff cannot approve reports.');

    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const found = await client.query<{
        id: string;
        salonId: string | null;
        authorRole: string;
        level: ChainLevel;
        position: number;
        approvedAt: Date | null;
      }>(
        `select r.id, r.salon_id as "salonId", u.role as "authorRole",
                rs.level, rs.position, rs.approved_at as "approvedAt"
         from reports r
         join users u on u.id = r.created_by
         join report_steps rs on rs.report_id = r.id
         where r.id = $1 and rs.skipped = false
           and rs.approved_at is null
         order by rs.position
         limit 1
         for update of r, rs`,
        [id],
      );

      if (!found.rows[0]) {
        const report = await client.query<{ id: string }>(
          'select id from reports where id = $1',
          [id],
        );
        if (!report.rows[0]) {
          await client.query('rollback');
          throw this.notFound();
        }
        await client.query('rollback');
        throw new HttpException(
          { code: ErrorCodes.CONFLICT, message: 'This report is already fully approved.' },
          HttpStatus.CONFLICT,
        );
      }

      const next = found.rows[0]!;
      const ownLevel: ChainLevel | null = actor.role === 'manager'
        ? 'manager'
        : actor.role === 'cluster'
          ? 'cluster'
          : actor.role === 'admin'
            ? 'admin'
            : null;
      if (ownLevel) {
        const already = await client.query(
          'select 1 from report_steps where report_id = $1 and level = $2 and approved_at is not null',
          [id, ownLevel],
        );
        if (already.rows[0]) {
          await client.query('rollback');
          throw new HttpException(
            { code: ErrorCodes.CONFLICT, message: 'This report is already approved at your tier.' },
            HttpStatus.CONFLICT,
          );
        }
      }
      if (actor.role === 'manager') {
        if (next.level !== 'manager' || next.authorRole !== 'staff'
          || !next.salonId || !actor.salonIds.includes(next.salonId)) {
          await client.query('rollback');
          throw this.forbidden('The approval turn belongs to another tier or is outside your scope.');
        }
      } else if (actor.role === 'cluster') {
        if (next.level !== 'cluster' || !next.salonId || !actor.salonIds.includes(next.salonId)) {
          await client.query('rollback');
          throw this.forbidden('The approval turn belongs to another tier or is outside your scope.');
        }
      } else if (actor.role === 'admin') {
        if (next.level !== 'admin') {
          await client.query('rollback');
          throw this.forbidden('The approval turn belongs to another tier.');
        }
      }

      await client.query(
        `update report_steps
         set approved_at = now(), approved_by = $1
         where report_id = $2 and level = $3 and position = $4
           and approved_at is null and skipped = false`,
        [actor.id, id, next.level, next.position],
      );
      const result = await client.query<Row>(
        `select ${COLUMNS} from reports r ${JOINS} where r.id = $2::text`,
        [actor.id, id],
      );
      await client.query('commit');
      return this.toReport(result.rows[0]!);
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  async upload(
    actor: Actor,
    input: { buffer: Buffer; filename: string; mime: string },
  ): Promise<{ key: string; name: string; size: number; contentType: string }> {
    if (input.buffer.length > 10 * 1024 * 1024) {
      throw new HttpException(
        { code: ErrorCodes.FILE_TOO_LARGE, message: 'A report file can be at most 10 MB.' },
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }
    const detected = sniffFile(input.buffer, input.filename);
    if (!detected) {
      throw new HttpException(
        { code: ErrorCodes.VALIDATION, message: 'That file type is not allowed.' },
        HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      );
    }
    const key = `reports/${actor.id}/${randomUUID()}.${detected.extension}`;
    await this.files.put(key, input.buffer, {
      contentType: detected.contentType,
      contentLength: input.buffer.length,
      contentDisposition: `attachment; filename="${safeFilename(input.filename)}"`,
      metadata: { originalName: safeFilename(input.filename) },
    });
    return {
      key,
      name: input.filename,
      size: input.buffer.length,
      contentType: detected.contentType,
    };
  }

  private async attachmentFor(
    actor: Actor,
    mode: AttachmentMode,
    url: string | undefined,
    key: string | undefined,
    filename: string | undefined,
    editing: boolean,
  ): Promise<{
    change: boolean;
    type: 'url' | 'file' | null;
    url: string | null;
    key: string | null;
    name: string | null;
    size: number | null;
    contentType: string | null;
  }> {
    const bad = (message: string) =>
      new HttpException(
        { code: ErrorCodes.VALIDATION, message, details: { message: [message] } },
        HttpStatus.BAD_REQUEST,
      );
    if (mode === 'keep') {
      if (!editing) throw bad('Nothing to keep on a new report.');
      if (url || key || filename) throw bad('Send a link or file with its attachment mode.');
      return { change: false, type: null, url: null, key: null, name: null, size: null, contentType: null };
    }
    if (mode === 'none') {
      if (url || key || filename) throw bad('Send a link or file only with its attachment mode.');
      return { change: true, type: null, url: null, key: null, name: null, size: null, contentType: null };
    }
    if (mode === 'url') {
      if (key) throw bad('Send either a link or a file, never both.');
      let parsed: URL;
      try {
        parsed = new URL((url ?? '').trim());
      } catch {
        throw bad('Use a full link, starting with http:// or https://.');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw bad('Use a full link, starting with http:// or https://.');
      }
      return {
        change: true,
        type: 'url',
        url: parsed.toString(),
        key: null,
        name: null,
        size: null,
        contentType: null,
      };
    }
    if (!key) throw bad('Choose an uploaded file.');
    if (!key.startsWith(`reports/${actor.id}/`) || key.includes('..')) {
      throw bad('That file key does not belong to you.');
    }
    if (!await this.files.exists(key)) throw bad('That uploaded file does not exist.');
    const stat = await this.files.stat(key);
    const name = filename?.trim() || stat.metadata.originalName || key.split('/').pop() || 'attachment';
    return {
      change: true,
      type: 'file',
      url: null,
      key,
      name,
      size: stat.size,
      contentType: stat.contentType,
    };
  }

  private async deleteFileBestEffort(key: string): Promise<void> {
    try {
      await this.files.delete(key);
    } catch (error) {
      console.error('reports file cleanup failed', { key, error });
    }
  }

  private async toReport(row: Row): Promise<Report> {
    const {
      attachmentType,
      attachmentUrl,
      attachmentKey,
      attachmentName,
      attachmentSize,
      attachmentContentType,
      submittedAt,
      editedAt,
      editableUntil,
      ...rest
    } = row;
    let attachment: Report['attachment'] = null;
    if (attachmentType === 'url' && attachmentUrl) {
      attachment = { type: 'url', url: attachmentUrl };
    } else if (attachmentType === 'file' && attachmentKey) {
      const url = await this.files.signedUrl(attachmentKey, {
        expiresIn: '15m',
        filename: attachmentName ?? undefined,
        disposition: 'attachment',
      });
      attachment = {
        type: 'file',
        url,
        name: attachmentName ?? 'attachment',
        size: attachmentSize ?? 0,
        contentType: attachmentContentType ?? 'application/octet-stream',
      };
    }
    return {
      ...rest,
      submittedAt: submittedAt.toISOString(),
      editedAt: editedAt ? editedAt.toISOString() : null,
      editableUntil: editableUntil.toISOString(),
      attachment,
    };
  }

  /** A write touched nothing: say why (not visible, not yours, or the window has passed). */
  private async whyNot(actor: Actor, id: string): Promise<never> {
    const result = await this.pool.query<{ createdBy: string | null }>(
      `select r.created_by as "createdBy" from reports r ${JOINS} where r.id = $4::text and ${VISIBLE}`,
      [actor.id, actor.role, actor.salonIds, id],
    );
    const row = result.rows[0];
    if (!row) throw this.notFound();
    if (row.createdBy !== actor.id) throw this.forbidden('Only the person who filed a report can change it.');
    throw new HttpException(
      { code: ErrorCodes.RECORD_LOCKED, message: `A report can be changed only within ${EDIT_WINDOW_MINUTES} minutes of submitting it.` },
      HttpStatus.CONFLICT,
    );
  }

  private invalid(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.VALIDATION, message, details: { message: [message] } }, HttpStatus.BAD_REQUEST);
  }

  private forbidden(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.FORBIDDEN, message }, HttpStatus.FORBIDDEN);
  }

  private notFound(): HttpException {
    return new HttpException({ code: ErrorCodes.NOT_FOUND, message: 'That report does not exist.' }, HttpStatus.NOT_FOUND);
  }

  private offDay(): HttpException {
    return new HttpException({ code: ErrorCodes.DAY_NOT_ELIGIBLE, message: 'Today is a day off: there is no report today.' }, HttpStatus.BAD_REQUEST);
  }
}

/** Trimmed works, none empty. */
function cleanWorks(works: string[]): string[] {
  const clean = works.map((work) => work.trim());
  if (clean.some((work) => !work)) {
    const message = 'A work cannot be empty.';
    throw new HttpException({ code: ErrorCodes.VALIDATION, message, details: { message: [message] } }, HttpStatus.BAD_REQUEST);
  }
  return clean;
}

function sniffFile(buffer: Buffer, filename: string):
  | { extension: string; contentType: string }
  | null {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if (buffer.subarray(0, 5).toString() === '%PDF-' && ext === 'pdf') {
    return { extension: 'pdf', contentType: 'application/pdf' };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
    && (ext === 'jpg' || ext === 'jpeg')) {
    return { extension: ext === 'jpeg' ? 'jpeg' : 'jpg', contentType: 'image/jpeg' };
  }
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && ext === 'png') {
    return { extension: 'png', contentType: 'image/png' };
  }
  if (buffer.subarray(0, 6).toString() === 'GIF87a' || buffer.subarray(0, 6).toString() === 'GIF89a') {
    if (ext === 'gif') return { extension: 'gif', contentType: 'image/gif' };
  }
  if (buffer.subarray(0, 4).toString() === 'RIFF'
    && buffer.subarray(8, 12).toString() === 'WEBP'
    && ext === 'webp') {
    return { extension: 'webp', contentType: 'image/webp' };
  }
  if (buffer.subarray(4, 8).toString() === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString();
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand) && ext === 'heic') {
      return { extension: 'heic', contentType: 'image/heic' };
    }
  }
  if (buffer.subarray(0, 8).equals(Buffer.from('D0CF11E0A1B11AE1', 'hex'))) {
    const legacy: Record<string, string> = {
      doc: 'application/msword',
      xls: 'application/vnd.ms-excel',
      ppt: 'application/vnd.ms-powerpoint',
    };
    if (legacy[ext]) return { extension: ext, contentType: legacy[ext]! };
  }
  if (buffer.subarray(0, 2).toString() === 'PK') {
    const text = buffer.toString('latin1');
    if (text.includes('word/') && ext === 'docx') {
      return { extension: 'docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
    }
    if (text.includes('xl/') && ext === 'xlsx') {
      return { extension: 'xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    }
    if (text.includes('ppt/') && ext === 'pptx') {
      return { extension: 'pptx', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
    }
  }
  if (ext === 'csv' && looksLikeText(buffer)) {
    return { extension: 'csv', contentType: 'text/csv' };
  }
  if (ext === 'txt' && looksLikeText(buffer)) {
    return { extension: 'txt', contentType: 'text/plain' };
  }
  return null;
}

function looksLikeText(buffer: Buffer): boolean {
  if (!buffer.length) return false;
  const sample = buffer.subarray(0, 8192);
  let control = 0;
  for (const byte of sample) {
    if (byte === 0) return false;
    if ((byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127) control++;
  }
  return control / sample.length <= 0.02;
}

function safeFilename(filename: string): string {
  return filename.replace(/[\r\n"]/g, '_').slice(0, 180);
}

