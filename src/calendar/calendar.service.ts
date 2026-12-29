import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDisk, type StorageDisk } from '@nestjs/storage';
import type { Pool, PoolClient } from 'pg';
import type { Actor } from '../auth/actor.js';
import { ErrorCodes, type ErrorCode } from '../common/codes.js';
import { daysBetween, isDate, todayInKolkata } from '../common/dates.js';
import { PG_POOL } from '../db/tokens.js';
import { safeFilename, sniffFile } from '../storage/file-type.js';
import { FILES_DISK } from '../storage/storage.options.js';
import { EVENT_BADGES, EVENT_TYPES, NOTICE_BADGES, type Badge, type EventBadge, type EventType, type NoticeBadge } from './calendar.dto.js';
import { EFFECTIVE_STATUS, settleTasks } from './settle.js';
import {
  CLOSES_EXTENSION,
  DELETABLE_STATUSES,
  EDITABLE_STATUSES,
  allowedRules,
  fieldsOf,
  ruleFor,
  whoOn,
  type ActionField,
  type TaskAction,
  type TaskStatus,
  type Who,
} from './task-transitions.js';

/** The most events one list returns (§2.8); more sets `truncated`. */
const LIST_CAP = 2000;
/** The Updates list (no dates): cards a page. */
export const PAGE_SIZE = 50;
const HISTORY_PAGE = 20;
/** A list covers at most this many India days. */
const MAX_RANGE_DAYS = 62;
/** An announcement runs for at most this many India days (§2.6). */
const MAX_ANNOUNCEMENT_DAYS = 31;
/** Announcement images: JPEG, PNG or WebP, at most 2 MB (§2.6). */
export const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

type Person = { id: string; name: string; role: string };

export type CalendarEvent = {
  id: string;
  type: EventType;
  title: string;
  description: string | null;
  status: string;
  startsAt: string;
  endsAt: string;
  createdBy: Person | null;
  assignee: Person | null;
  salon: { id: string; name: string } | null;
  priority: string | null;
  rejectCount: number;
  hold: { until: string; reason: string | null } | null;
  cancelReason: string | null;
  remarks: string | null;
  extension: { until: string; reason: string } | null;
  /** Meetings and event announcements: upcoming, live or ended while scheduled; null otherwise. */
  phase: 'upcoming' | 'live' | 'ended' | null;
  /** An announcement's kind: `notice` (no dates; published or revoked) or `event` (dated). Null for tasks and meetings. */
  kind: AnnouncementKind | null;
  /** An announcement's badge — a notice's (warning, urgent, …) or an event's (offer, contest, …) — each with its own colour on screen. Null everywhere else. */
  badge: Badge | null;
  location: string | null;
  members: Person[] | null;
  /** A task made for several people: every task of the group (for its creator and admin; null otherwise). */
  group: { id: string; total: number; done: number; tasks: Array<{ id: string; assignee: { id: string; name: string } | null; status: string; deadline: string }> } | null;
  /** After an edit of a group's task: the others the edit did not reach (under review, completed or cancelled), or whose deadline it could not move. */
  skipped?: Array<{ id: string; name: string; reason: string }>;
  audience: { all: boolean; salons: Array<{ id: string; name: string }> } | null;
  image: { url: string; name: string; contentType: string } | null;
  /**
   * An announcement's acknowledgements (null for tasks and meetings): when the caller acknowledged it,
   * whether they still can (everyone it is for, not its poster), and for its poster and admin, who has.
   */
  acknowledgement: {
    mine: string | null;
    canAcknowledge: boolean;
    tracking: { done: number; total: number; people: Array<{ id: string; name: string; role: string; at: string | null }> } | null;
  } | null;
  createdAt: string;
  updatedAt: string;
  permissions: {
    canEdit: boolean;
    canDelete: boolean;
    actions: Array<{ action: EventActionName; label: string; fields: Partial<Record<ActionField, 'required' | 'optional'>> }>;
  };
};

/** Meetings and event announcements are `scheduled` or `cancelled`; notices `published` or `revoked`. One column with tasks. */
type Status = TaskStatus | 'scheduled' | 'published' | 'revoked';
export type AnnouncementKind = 'notice' | 'event';
export type { Badge, EventBadge, NoticeBadge };
/** A task step, or `cancel` / `revoke` for the other types. */
export type EventActionName = TaskAction | 'revoke';

type Row = {
  id: string;
  type: EventType;
  title: string;
  description: string | null;
  status: Status;
  storedStatus: Status;
  startsAt: Date;
  endsAt: Date;
  createdBy: string | null;
  createdByName: string | null;
  createdByRole: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  assigneeRole: string | null;
  salonId: string | null;
  salonName: string | null;
  priority: string | null;
  groupId: string | null;
  groupTasks: Array<{ id: string; assigneeId: string | null; assigneeName: string | null; status: string; endsAt: string }> | null;
  rejectCount: number;
  previousStatus: TaskStatus | null;
  holdReason: string | null;
  holdUntil: Date | null;
  cancelReason: string | null;
  remarks: string | null;
  extensionUntil: Date | null;
  extensionReason: string | null;
  phase: CalendarEvent['phase'];
  kind: AnnouncementKind | null;
  badge: Badge | null;
  location: string | null;
  audienceAll: boolean | null;
  audienceSalons: Array<{ id: string; name: string }>;
  members: Person[] | null;
  imageKey: string | null;
  imageName: string | null;
  imageContentType: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/** EFFECTIVE_STATUS for `g`, another task of the same group. */
const GROUP_STATUS = EFFECTIVE_STATUS.replace(/\be\./g, 'g.');

/** The status as the list shows it, for every type (the Updates filter). */
const SHOWN_STATE = `case
  when e.type = 'task' then ${EFFECTIVE_STATUS}
  when e.kind = 'notice' or e.status = 'cancelled' then e.status
  when now() < e.starts_at then 'upcoming' when now() < e.ends_at then 'live' else 'ended' end`;

/** One column list for every read and write; `e` is the event (a table or a CTE's rows). */
const COLUMNS = `e.id, e.type, e.title, e.description, ${EFFECTIVE_STATUS} as status, e.status as "storedStatus",
       e.starts_at as "startsAt", e.ends_at as "endsAt",
       e.created_by as "createdBy", cu.name as "createdByName", cu.role as "createdByRole",
       e.assignee_id as "assigneeId", au.name as "assigneeName", au.role as "assigneeRole",
       e.salon_id as "salonId", s.name as "salonName",
       e.priority, e.group_id as "groupId",
       case when e.group_id is not null then
         (select json_agg(json_build_object('id', g.id, 'assigneeId', g.assignee_id, 'assigneeName', gu.name,
                  'status', ${GROUP_STATUS}, 'endsAt', g.ends_at) order by gu.name, g.id)
          from calendar_events g left join users gu on gu.id = g.assignee_id where g.group_id = e.group_id)
       end as "groupTasks",
       e.reject_count as "rejectCount", e.previous_status as "previousStatus",
       e.hold_reason as "holdReason", e.hold_until as "holdUntil",
       e.cancel_reason as "cancelReason", e.remarks,
       e.extension_until as "extensionUntil", e.extension_reason as "extensionReason",
       case when e.type <> 'task' and e.status = 'scheduled' then
         case when now() < e.starts_at then 'upcoming' when now() < e.ends_at then 'live' else 'ended' end
       end as phase,
       e.kind, e.badge, e.location, e.audience_all as "audienceAll",
       (select coalesce(json_agg(json_build_object('id', x.id, 'name', x.name) order by x.name), '[]'::json)
        from salons x where x.id = any(e.audience_salon_ids)) as "audienceSalons",
       case when e.type = 'meeting' then
         (select coalesce(json_agg(json_build_object('id', mu.id, 'name', mu.name, 'role', mu.role) order by mu.name), '[]'::json)
          from calendar_meeting_members mm join users mu on mu.id = mm.user_id where mm.event_id = e.id)
       end as members,
       e.image_key as "imageKey", e.image_name as "imageName", e.image_content_type as "imageContentType",
       e.created_at as "createdAt", e.updated_at as "updatedAt"`;
const JOINS = `left join users cu on cu.id = e.created_by
       left join users au on au.id = e.assignee_id
       left join salons s on s.id = e.salon_id`;

/**
 * Who sees an event. $1 caller id, $2 role, $3 salons.
 * - A task (D4): admin, the creator and the assignee only.
 * - A meeting (D9): its members (the creator is one) and admin.
 * - An announcement (D10): admin, the poster, and everyone in its salons (all salons, or the chosen
 *   ones: staff by their salon, managers and cluster managers by the salons they run).
 */
const VISIBLE = `((e.type = 'task' and (
          $2::text = 'admin'
          or e.created_by = $1::text
          or e.assignee_id = $1::text))
       or (e.type = 'meeting' and ($2 = 'admin'
          or exists (select 1 from calendar_meeting_members mm where mm.event_id = e.id and mm.user_id = $1::text)))
       or (e.type = 'announcement' and ($2 = 'admin' or e.created_by = $1::text
          or e.audience_all or e.audience_salon_ids && $3::text[])))`;

/**
 * The types a role's menus open: Updates (calendar) tasks and meetings, Notices announcements. Admin
 * has every type.
 */
export function eventTypes(actor: Actor): EventType[] {
  if (actor.role === 'admin') return [...EVENT_TYPES];
  return [
    ...(actor.menus.includes('calendar') ? (['task', 'meeting'] as const) : []),
    ...(actor.menus.includes('notices') ? (['announcement'] as const) : []),
  ];
}

/** VISIBLE, narrowed to the types the caller's menus open (fixed names, never input). */
function visible(actor: Actor): string {
  const types = eventTypes(actor);
  return types.length ? `(${VISIBLE} and e.type in (${types.map((type) => `'${type}'`).join(', ')}))` : 'false';
}

/** Whom the caller may assign a task to (D3), for a user `u`. $1 caller id, $2 role, $3 salons. */
const ASSIGNABLE = `(u.active and (
         u.id = $1::text
         or ($2::text = 'admin' and u.role <> 'admin')
         or ($2 = 'cluster' and ((u.role = 'staff' and u.salon_id = any($3::text[]))
                                 or (u.role = 'manager' and exists (
                                       select 1 from salons ms
                                       where ms.manager_id = u.id and ms.archived = false and ms.id = any($3::text[])))))
         or ($2 = 'manager' and u.role = 'staff' and u.salon_id = any($3::text[]))))`;

/**
 * Whom the caller may invite to a meeting (§2.5), for a user `u`: whoever they may assign a task to,
 * admin, and their own superiors (a salon manager's cluster managers). $1 caller id, $2 role, $3 salons.
 */
const INVITABLE = `(u.active and (
         ${ASSIGNABLE}
         or u.role = 'admin'
         or ($2::text = 'admin')
         or ($2 = 'manager' and u.role = 'cluster' and exists (
               select 1 from salons cs where cs.cluster_id = u.id and cs.archived = false and cs.id = any($3::text[])))))`;

/** The salon a task for `u` belongs to (D13): staff their salon, a salon manager their first salon, otherwise none. */
const TASK_SALON = `(case
         when u.role = 'staff' then u.salon_id
         when u.role = 'manager' then (select ms.id from salons ms
                                       where ms.manager_id = u.id and ms.archived = false order by ms.id limit 1)
       end)`;

/** Column → SQL cast, for the dynamic SET of an action or an edit. */
const CASTS: Record<string, string> = {
  status: 'text', title: 'text', description: 'text', priority: 'text', remarks: 'text',
  previous_status: 'text', hold_reason: 'text', hold_until: 'timestamptz', cancel_reason: 'text',
  extension_until: 'timestamptz', extension_reason: 'text', ends_at: 'timestamptz',
  assignee_id: 'text', salon_id: 'text', reject_count: 'int', starts_at: 'timestamptz', location: 'text',
  badge: 'text', audience_all: 'boolean', audience_salon_ids: 'text[]', image_key: 'text', image_name: 'text', image_content_type: 'text',
};

type Change = Record<string, string | number | boolean | string[] | null>;
type LogEntry = { action: string; from: string | null; to: string | null; note: string | null; meta?: Record<string, unknown> };

/** The fields each type takes on create and edit (§2.8); another type's fields are a 400. */
const CREATE_FIELDS: Record<EventType, readonly string[]> = {
  task: ['type', 'title', 'description', 'assigneeId', 'assigneeIds', 'deadline', 'priority'],
  meeting: ['type', 'title', 'description', 'startsAt', 'durationMinutes', 'location', 'memberIds'],
  announcement: ['type', 'kind', 'badge', 'title', 'description', 'startDate', 'endDate', 'audienceAll', 'audienceSalonIds', 'imageKey'],
};
const EDIT_FIELDS: Record<EventType, readonly string[]> = {
  task: ['title', 'description', 'deadline', 'priority'],
  meeting: ['title', 'description', 'startsAt', 'durationMinutes', 'location', 'memberIds'],
  announcement: ['title', 'description', 'badge', 'startDate', 'endDate', 'audienceAll', 'audienceSalonIds', 'imageKey', 'removeImage'],
};

export type CreateInput = {
  type: EventType;
  title: string;
  description?: string;
  assigneeId?: string;
  assigneeIds?: string[];
  deadline?: string;
  priority?: string;
  startsAt?: string;
  durationMinutes?: number;
  location?: string;
  memberIds?: string[];
  startDate?: string;
  endDate?: string;
  audienceAll?: boolean;
  audienceSalonIds?: string[];
  imageKey?: string;
  kind?: AnnouncementKind;
  badge?: Badge;
};
/** `badge` may be null on edit (take the badge away); description likewise. */
export type EditInput = Omit<Partial<Omit<CreateInput, 'type' | 'description' | 'kind' | 'assigneeIds' | 'badge'>>, 'badge'> & { description?: string | null; badge?: Badge | null; removeImage?: boolean };

/** A step's work: the saved row, and stored files to delete once it commits. */
type Work = (client: PoolClient, row: Row, who: Set<Who>, dbNow: Date, later: string[]) => Promise<Row>;

/** Tasks, meetings and announcements (calendar-module.md). */
@Injectable()
export class CalendarService {
  private readonly logger = new Logger(CalendarService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @InjectDisk(FILES_DISK) private readonly files: StorageDisk,
  ) {}

  /**
   * Events in an India date range: a task on its deadline day, others on every day they span.
   * With neither date: every event the caller can see, latest change first (the Updates list).
   */
  async list(
    actor: Actor,
    query: { from?: string; to?: string; type?: EventType; except?: EventType; status?: string; assigneeId?: string; mine?: boolean; page?: number; state?: string },
  ): Promise<{ items: CalendarEvent[]; truncated: boolean; page?: number; pageSize?: number; total?: number; totalPages?: number }> {
    const ranged = query.from !== undefined || query.to !== undefined;
    if (!ranged) return this.listPage(actor, query);
    if (ranged) {
      if (!query.from || !query.to || !isDate(query.from) || !isDate(query.to)) throw invalid('Use real dates (YYYY-MM-DD).');
      const days = daysBetween(query.from, query.to) + 1;
      if (days < 1) throw invalid('to must be on or after from.');
      if (days > MAX_RANGE_DAYS) throw invalid(`A range can cover at most ${MAX_RANGE_DAYS} days.`);
    }
    const result = await this.pool.query<Row>(
      `select ${COLUMNS}
       from calendar_events e
       ${JOINS}
       where ${visible(actor)}
         and ($4::date is null or case when e.type = 'task'
                then e.ends_at >= ($4::date::timestamp at time zone 'Asia/Kolkata')
                 and e.ends_at < (($5::date + 1)::timestamp at time zone 'Asia/Kolkata')
                else e.starts_at < (($5::date + 1)::timestamp at time zone 'Asia/Kolkata')
                 and e.ends_at >= ($4::date::timestamp at time zone 'Asia/Kolkata')
              end)
         and ($6::text is null or e.type = $6)
         and ($7::text is null or ${EFFECTIVE_STATUS} = $7)
         and ($8::text is null or e.assignee_id = $8)
         and (not $9::boolean or e.created_by = $1 or e.assignee_id = $1)
         and ($10::text is null or e.type <> $10)
       order by case when $4::date is null then e.updated_at end desc, e.ends_at, e.id
       limit ${LIST_CAP + 1}`,
      [actor.id, actor.role, actor.salonIds, query.from ?? null, query.to ?? null, query.type ?? null,
        query.status ?? null, query.assigneeId ?? null, query.mine ?? false, query.except ?? null],
    );
    const rows = result.rows.slice(0, LIST_CAP);
    return { items: await Promise.all(rows.map((row) => this.present(row, actor))), truncated: result.rows.length > LIST_CAP };
  }

  /**
   * The Updates list: every visible event, latest change first, 50 a page. A task group is one card:
   * its latest-changed task the caller sees (which carries the whole group).
   */
  private async listPage(
    actor: Actor, query: { type?: EventType; except?: EventType; status?: string; state?: string; page?: number },
  ): Promise<{ items: CalendarEvent[]; truncated: boolean; page: number; pageSize: number; total: number; totalPages: number }> {
    const page = query.page ?? 1;
    const result = await this.pool.query<Row & { total: string }>(
      `with shown as (
         select e.id, e.updated_at,
                row_number() over (partition by coalesce(e.group_id, e.id) order by e.updated_at desc, e.id) as nth
         from calendar_events e ${JOINS}
         where ${visible(actor)}
           and ($4::text is null or e.type = $4)
           and ($5::text is null or ${EFFECTIVE_STATUS} = $5)
           and ($6::text is null or (${SHOWN_STATE}) = $6)
           and ($8::text is null or e.type <> $8)
       ), cards as (
         select id, updated_at, count(*) over () as total from shown where nth = 1
         order by updated_at desc, id limit ${PAGE_SIZE} offset $7
       )
       select ${COLUMNS}, c.total::text as total
       from cards c join calendar_events e on e.id = c.id ${JOINS}
       order by c.updated_at desc, c.id`,
      [actor.id, actor.role, actor.salonIds, query.type ?? null, query.status ?? null, query.state ?? null, (page - 1) * PAGE_SIZE, query.except ?? null],
    );
    // Past the last page there are no rows: count again for the total.
    const total: number = result.rows.length
      ? Number(result.rows[0]!.total)
      : page === 1 ? 0 : (await this.listPage(actor, { ...query, page: 1 })).total;
    return {
      items: await Promise.all(result.rows.map((row) => this.present(row, actor))),
      truncated: false, page, pageSize: PAGE_SIZE, total, totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    };
  }

  /** The latest announcements still in force: notices not revoked, events not over (the dashboard). */
  async current(actor: Actor, limit: number): Promise<CalendarEvent[]> {
    const result = await this.pool.query<Row>(
      `select ${COLUMNS} from calendar_events e ${JOINS}
       where ${visible(actor)} and e.type = 'announcement' and (${SHOWN_STATE}) in ('published', 'live', 'upcoming')
       order by e.created_at desc, e.id limit $4`,
      [actor.id, actor.role, actor.salonIds, limit],
    );
    return Promise.all(result.rows.map((row) => this.present(row, actor)));
  }

  async get(actor: Actor, id: string): Promise<CalendarEvent> {
    const row = await this.find(this.pool, actor, id);
    if (!row) throw notFound();
    return this.present(row, actor);
  }

  /** An event's trail (§2.4), newest first, 20 a page. Only for those who can see the event. */
  async history(actor: Actor, id: string, page = 1) {
    // A task's ended hold or passed deadline is written down here, on read, so its History shows
    // the system entries without a background job settling it first. Only when the caller can
    // see the task; the query below still decides visibility (and 404s) for the log itself.
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const seen = await client.query<{ type: string }>(
        `select e.type from calendar_events e ${JOINS} where e.id = $4 and ${visible(actor)} limit 1`,
        [actor.id, actor.role, actor.salonIds, id],
      );
      if (seen.rows[0]?.type === 'task') await settleTasks(client, id);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    const result = await this.pool.query<{
      id: string;
      action: string;
      fromStatus: string | null;
      toStatus: string | null;
      note: string | null;
      meta: Record<string, unknown>;
      createdAt: Date;
      actorId: string | null;
      actorName: string | null;
    }>(
      `select l.id::text, l.action, l.from_status as "fromStatus", l.to_status as "toStatus", l.note, l.meta,
              l.created_at as "createdAt", l.actor_id as "actorId", a.name as "actorName"
       from calendar_event_log l
       left join users a on a.id = l.actor_id
       where l.event_id = $4
         and exists (select 1 from calendar_events e ${JOINS} where e.id = $4 and ${visible(actor)})
         -- Who acknowledged is for the poster and admin; anyone else sees only their own.
         and (l.action <> 'acknowledged' or l.actor_id = $1 or $2 = 'admin'
              or exists (select 1 from calendar_events pe where pe.id = $4 and pe.created_by = $1))
       order by l.created_at desc, l.id desc
       limit ${HISTORY_PAGE + 1} offset $5`,
      [actor.id, actor.role, actor.salonIds, id, (page - 1) * HISTORY_PAGE],
    );
    // Every event has at least its "created" entry: nothing on the first page means it is not visible.
    if (!result.rows.length && page === 1) throw notFound();
    if (!result.rows.length) await this.get(actor, id);
    return {
      items: result.rows.slice(0, HISTORY_PAGE).map((row) => ({
        id: row.id,
        action: row.action,
        fromStatus: row.fromStatus,
        toStatus: row.toStatus,
        note: row.note,
        meta: row.meta,
        createdAt: row.createdAt.toISOString(),
        actor: row.actorId ? { id: row.actorId, name: row.actorName ?? 'Someone' } : null,
      })),
      page,
      hasMore: result.rows.length > HISTORY_PAGE,
    };
  }

  /**
   * The assignee picker (D3) or the meeting member picker (§2.5): people the caller may pick, searched
   * on the server by name, email or salon (their own salon, or for a cluster manager any salon they run); `selected` first.
   */
  async people(actor: Actor, query: { purpose?: 'task' | 'meeting'; q?: string; limit?: number; selected?: string }) {
    const meeting = query.purpose === 'meeting';
    if (meeting && actor.role === 'staff') throw forbidden('Staff do not create meetings.');
    const scope = meeting ? INVITABLE : ASSIGNABLE;
    const limit = query.limit ?? 20;
    const search = query.q?.trim() ? `%${query.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const result = await this.pool.query<{ id: string; name: string; role: string; email: string | null; salonName: string | null }>(
      `select id, name, role, email, "salonName" from (
         (select u.id, u.name, u.role, u.email, (select name from salons where id = ${TASK_SALON}) as "salonName", 0 as rank
          from users u where ${scope} and u.id = $6)
         union all
         (select u.id, u.name, u.role, u.email, (select name from salons where id = ${TASK_SALON}) as "salonName", 1 as rank
          from users u
          where ${scope}
            and ($4::text is null or u.name ilike $4 or u.email ilike $4
                 or (select name from salons where id = ${TASK_SALON}) ilike $4
                 or exists (select 1 from salons cs where cs.cluster_id = u.id and cs.archived = false and cs.name ilike $4))
            and u.id is distinct from $6
          order by u.name limit $5)
       ) picked
       order by rank, name
       limit $5`,
      [actor.id, actor.role, actor.salonIds, search, limit, query.selected ?? null],
    );
    return result.rows;
  }

  /** A new event of any type, with only that type's fields (§2.8). */
  async create(actor: Actor, input: CreateInput): Promise<CalendarEvent> {
    onlyFields(input, CREATE_FIELDS[input.type]);
    if (!eventTypes(actor).includes(input.type)) {
      throw forbidden(input.type === 'announcement' ? 'Your role does not have Notices.' : 'Your role does not have Tasks & meetings.');
    }
    if (input.type === 'meeting') return this.createMeeting(actor, input);
    if (input.type === 'announcement') return this.createAnnouncement(actor, input);
    if (input.assigneeId !== undefined && input.assigneeIds !== undefined) {
      throw invalid('Choose assigneeId or assigneeIds, not both.');
    }
    const ids = input.assigneeIds ? [...new Set(input.assigneeIds)] : [input.assigneeId!];
    const task = input as CreateInput & { deadline: string };
    if (ids.length === 1) return this.present(await this.insertTask(this.pool, actor, { ...task, assigneeId: ids[0]! }, null), actor);
    return this.createTaskGroup(actor, task, ids);
  }

  /** One task for each person, made together under one group id; all or none. */
  private async createTaskGroup(actor: Actor, input: CreateInput & { deadline: string }, ids: string[]): Promise<CalendarEvent> {
    const groupId = randomUUID();
    const client = await this.pool.connect();
    let first: string;
    try {
      await client.query('begin');
      const rows: Row[] = [];
      for (const assigneeId of ids) rows.push(await this.insertTask(client, actor, { ...input, assigneeId }, groupId));
      first = rows[0]!.id;
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    return this.get(actor, first);
  }

  /** A task, to someone the caller may assign to (D3), due in the future (D14). One statement. */
  private async insertTask(
    db: Pool | PoolClient,
    actor: Actor,
    input: { title: string; description?: string; assigneeId: string; deadline: string; priority?: string },
    groupId: string | null,
  ): Promise<Row> {
    const title = cleanTitle(input.title);
    const description = cleanText(input.description);
    const deadline = moment(input.deadline);
    const result = await db.query<Row & { targetFound: boolean; targetActive: boolean; targetAllowed: boolean; futureDeadline: boolean }>(
      `with target as (
         select u.id, u.active, ${ASSIGNABLE} as allowed, ${TASK_SALON} as salon_id
         from users u where u.id = $4
       ),
       ins as (
         insert into calendar_events (id, type, title, description, status, starts_at, ends_at,
                                      created_by, assignee_id, salon_id, priority, group_id)
         select $5, 'task', $6, $7, 'assigned', now(), $8::timestamptz, $1, t.id, t.salon_id, $9, $10::text
         from target t
         where t.allowed and $8::timestamptz > now()
         returning *
       ),
       logged as (
         insert into calendar_event_log (event_id, actor_id, action, to_status, meta)
         select i.id, $1, 'created', 'assigned',
                jsonb_build_object('assigneeId', i.assignee_id, 'assigneeName', u.name, 'deadline', i.ends_at)
         from ins i join users u on u.id = i.assignee_id
       )
       select (t.id is not null) as "targetFound", coalesce(t.active, false) as "targetActive",
              coalesce(t.allowed, false) as "targetAllowed", ($8::timestamptz > now()) as "futureDeadline", made.*
       from (select 1) one
       left join target t on true
       left join (select ${COLUMNS} from ins e ${JOINS}) made on true`,
      [actor.id, actor.role, actor.salonIds, input.assigneeId, randomUUID(), title, description, deadline,
        input.priority ?? 'normal', groupId],
    );
    const row = result.rows[0]!;
    if (row.id) return row;
    if (!row.targetFound || !row.targetActive) throw invalid('Choose an active person to assign the task to.');
    if (!row.targetAllowed) throw outOfScope('You cannot assign a task to this person.');
    throw invalid('The deadline must be in the future.');
  }

  /** Edits an event's fields (never its status), with only that type's fields. */
  async update(actor: Actor, id: string, input: EditInput): Promise<CalendarEvent> {
    const skipped: NonNullable<CalendarEvent['skipped']> = [];
    const event = await this.inEvent(actor, id, async (client, row, who, dbNow, later) => {
      onlyFields(input, EDIT_FIELDS[row.type]);
      if (row.type === 'meeting') return this.editMeeting(client, actor, row, who, dbNow, input);
      if (row.type === 'announcement') return this.editAnnouncement(client, actor, row, who, input, later);
      return this.editTask(client, actor, row, who, dbNow, input, skipped);
    });
    return skipped.length ? { ...event, skipped } : event;
  }

  /** Edits a task's fields (§2.3): by the creator or admin, while assigned, in progress, on hold or failed. */
  private async editTask(
    client: PoolClient, actor: Actor, row: Row, who: Set<Who>, dbNow: Date, input: EditInput,
    skipped: NonNullable<CalendarEvent['skipped']> = [],
  ): Promise<Row> {
    const id = row.id;
    {
      if (!who.has('C') && !who.has('S')) throw forbidden('Only the person who created this task can edit it.');
      if (!EDITABLE_STATUSES.includes(row.status as TaskStatus)) {
        throw transition(`A task cannot be edited while it is ${statusLabel(row.status)}.`);
      }
      const set: Change = {};
      const changes: Record<string, unknown> = {};
      if (input.title !== undefined) {
        const title = cleanTitle(input.title);
        if (title !== row.title) { set.title = title; changes.title = [row.title, title]; }
      }
      if (input.description !== undefined) {
        const description = cleanText(input.description ?? undefined);
        if (description !== row.description) { set.description = description; changes.description = true; }
      }
      if (input.priority !== undefined && input.priority !== row.priority) {
        set.priority = input.priority;
        changes.priority = [row.priority, input.priority];
      }
      let to: TaskStatus | null = null;
      if (input.deadline !== undefined) {
        const deadline = new Date(moment(input.deadline));
        if (deadline.getTime() !== row.endsAt.getTime()) {
          if (deadline <= dbNow) throw invalid('The deadline must be in the future.');
          if (row.status === 'on_hold' && row.holdUntil && deadline < row.holdUntil) {
            throw invalid('The deadline cannot be before the end of the hold.');
          }
          set.ends_at = deadline.toISOString();
          changes.deadline = [row.endsAt.toISOString(), set.ends_at];
          // A new deadline revives a failed task (D6).
          if (row.status === 'failed') { set.status = 'assigned'; to = 'assigned'; }
        }
      }
      if (!Object.keys(changes).length) return row;
      const saved = await this.write(client, actor, id, set, [
        { action: 'edited', from: to ? row.status : null, to, note: null, meta: { changes } },
      ]);
      if (row.groupId) skipped.push(...await this.editGroup(client, actor, row, dbNow, input));
      return saved;
    }
  }

  /**
   * A group's edit reaches every other task of the group that can still be edited (assigned, in
   * progress, on hold or failed); tasks under review, completed or cancelled keep what they had.
   */
  private async editGroup(client: PoolClient, actor: Actor, row: Row, dbNow: Date, input: EditInput) {
    const skipped: NonNullable<CalendarEvent['skipped']> = [];
    const others = await client.query<{ id: string }>(
      'select id from calendar_events where group_id = $1 and id <> $2 order by id', [row.groupId, row.id]);
    for (const { id } of others.rows) {
      await settleTasks(client, id);
      const locked = await client.query<Row>(
        `select ${COLUMNS} from calendar_events e ${JOINS} where e.id = $1 for update of e`,
        [id],
      );
      const other = locked.rows[0];
      if (!other) continue;
      const name = other.assigneeName ?? 'Someone';
      if (!EDITABLE_STATUSES.includes(other.status as TaskStatus)) {
        skipped.push({ id, name, reason: statusLabel(other.status) });
        continue;
      }
      const set: Change = {};
      const changes: Record<string, unknown> = {};
      if (input.title !== undefined) {
        const title = cleanTitle(input.title);
        if (title !== other.title) { set.title = title; changes.title = [other.title, title]; }
      }
      if (input.description !== undefined) {
        const description = cleanText(input.description ?? undefined);
        if (description !== other.description) { set.description = description; changes.description = true; }
      }
      if (input.priority !== undefined && input.priority !== other.priority) {
        set.priority = input.priority;
        changes.priority = [other.priority, input.priority];
      }
      let to: TaskStatus | null = null;
      if (input.deadline !== undefined) {
        const deadline = new Date(moment(input.deadline));
        if (deadline.getTime() !== other.endsAt.getTime() && deadline > dbNow
            && !(other.status === 'on_hold' && other.holdUntil && deadline < other.holdUntil)) {
          set.ends_at = deadline.toISOString();
          changes.deadline = [other.endsAt.toISOString(), set.ends_at];
          if (other.status === 'failed') { set.status = 'assigned'; to = 'assigned'; }
        } else if (deadline.getTime() !== other.endsAt.getTime()) {
          skipped.push({ id, name, reason: 'deadline kept: on hold past the new deadline' });
        }
      }
      if (!Object.keys(changes).length) continue;
      await this.write(client, actor, id, set, [
        { action: 'edited', from: to ? other.status : null, to, note: null, meta: { changes, group: true } },
      ]);
    }
    return skipped;
  }

  /** One workflow step (§2.3), or cancelling a meeting or announcement. `from` is the status the caller saw: if it has moved on, 409. */
  async act(
    actor: Actor,
    id: string,
    input: { action: EventActionName; from: Status } & Partial<Record<ActionField, string>>,
  ): Promise<CalendarEvent> {
    return this.inEvent(actor, id, async (client, row, who, dbNow) => {
      if (row.type !== 'task') return this.cancelScheduled(client, actor, row, who, input);
      if (row.status !== input.from) {
        throw conflict(`This task is now ${statusLabel(row.status)}.`, toEvent(row, actor));
      }
      const rule = ruleFor(input.action as TaskAction);
      const pending = row.extensionUntil !== null;
      if (rule.extension === true && !pending) throw conflict('There is no pending extension request.', toEvent(row, actor));
      if (rule.extension === false && pending) throw invalid('An extension request is already pending.');
      const status = row.status as TaskStatus;
      const state = { status, createdBy: row.createdBy, assigneeId: row.assigneeId, extensionPending: pending };
      if (!allowedRules(state, who).some((allowed) => allowed.action === rule.action)) {
        const fits = rule.from.includes(status)
          && (rule.mode === 'both' || (rule.mode === 'self') === (row.createdBy !== null && row.createdBy === row.assigneeId));
        if (fits) throw forbidden('You cannot do this on this task.');
        throw transition(`"${rule.label}" is not possible while the task is ${statusLabel(row.status)}.`);
      }

      // The fields this step takes: required ones present, nothing else.
      const fields = fieldsOf(rule, who);
      const given = (Object.keys(input) as Array<keyof typeof input>)
        .filter((key) => key !== 'action' && key !== 'from' && input[key] !== undefined) as ActionField[];
      const extra = given.filter((key) => !fields[key]);
      if (extra.length) throw invalid(`"${rule.label}" does not take ${extra.join(', ')}.`);
      const value = (key: ActionField) => {
        const raw = input[key]?.trim();
        if (fields[key] === 'required' && !raw) throw invalid(`${fieldLabel(key)} is required.`);
        return raw || null;
      };

      const set: Change = {};
      const logs: LogEntry[] = [];
      const step = (to: TaskStatus, note: string | null, meta?: Record<string, unknown>) => {
        if (to !== row.status) set.status = to;
        logs.push({ action: rule.action, from: row.status, to, note, meta });
      };

      switch (rule.action) {
        case 'start':
          step('in_progress', null);
          break;
        case 'submit':
          step('on_review', value('note'));
          break;
        case 'approve':
        case 'complete': {
          const remarks = value('remarks');
          set.remarks = remarks;
          step('completed', remarks);
          break;
        }
        case 'reject':
          set.reject_count = row.rejectCount + 1;
          step('assigned', value('note'), { rejectCount: row.rejectCount + 1 });
          break;
        case 'hold': {
          const until = new Date(moment(value('holdUntil')!));
          if (until <= dbNow) throw invalid('The hold must end in the future.');
          if (until > row.endsAt) throw invalid('The hold must end on or before the deadline.');
          const reason = value('holdReason');
          Object.assign(set, { previous_status: row.status, hold_until: until.toISOString(), hold_reason: reason });
          step('on_hold', reason, { until: until.toISOString() });
          break;
        }
        case 'resume':
          Object.assign(set, { previous_status: null, hold_until: null, hold_reason: null });
          step(row.previousStatus!, null);
          break;
        case 'request_cancel': {
          // From a hold, the hold ends: a declined request returns to the status before the hold.
          const previous = row.status === 'on_hold' ? row.previousStatus! : row.status;
          const reason = value('reason');
          Object.assign(set, { previous_status: previous, hold_until: null, hold_reason: null, cancel_reason: reason });
          step('cancel_requested', reason);
          break;
        }
        case 'approve_cancel':
          set.previous_status = null;
          step('cancelled', null);
          break;
        case 'decline_cancel':
        case 'withdraw_cancel':
          Object.assign(set, { previous_status: null, cancel_reason: null });
          step(row.previousStatus!, rule.action === 'decline_cancel' ? value('note') : null);
          break;
        case 'cancel': {
          const reason = value('reason');
          Object.assign(set, { previous_status: null, hold_until: null, hold_reason: null, cancel_reason: reason });
          step('cancelled', reason);
          break;
        }
        case 'request_extension': {
          const until = new Date(moment(value('until')!));
          if (until <= row.endsAt || until <= dbNow) throw invalid('Ask for a date after the current deadline.');
          const reason = value('reason')!;
          Object.assign(set, { extension_until: until.toISOString(), extension_reason: reason });
          logs.push({ action: rule.action, from: row.status, to: row.status, note: reason, meta: { until: until.toISOString() } });
          break;
        }
        case 'approve_extension': {
          const chosen = value('deadline');
          const deadline = chosen ? new Date(moment(chosen)) : row.extensionUntil!;
          // D16: later than the current deadline and later than now.
          if (deadline <= row.endsAt || deadline <= dbNow) {
            throw invalid('Pick a new deadline after the current one and in the future.');
          }
          Object.assign(set, { ends_at: deadline.toISOString(), extension_until: null, extension_reason: null });
          const to = row.status === 'failed' ? 'assigned' : row.status;
          if (to !== row.status) set.status = to;
          logs.push({
            action: rule.action, from: row.status, to, note: null,
            meta: { from: row.endsAt.toISOString(), to: deadline.toISOString(), requested: row.extensionUntil!.toISOString() },
          });
          break;
        }
        case 'extend': {
          // Only this task: a group's other tasks keep their deadlines (Edit changes the whole group).
          const deadline = new Date(moment(value('deadline')!));
          if (deadline <= row.endsAt || deadline <= dbNow) {
            throw invalid('Pick a new deadline after the current one and in the future.');
          }
          set.ends_at = deadline.toISOString();
          const to = row.status === 'failed' ? 'assigned' : row.status;
          if (to !== row.status) set.status = to;
          logs.push({ action: rule.action, from: row.status, to, note: value('note'), meta: { from: row.endsAt.toISOString(), to: deadline.toISOString() } });
          break;
        }
        case 'decline_extension':
        case 'withdraw_extension':
          Object.assign(set, { extension_until: null, extension_reason: null });
          logs.push({
            action: rule.action, from: row.status, to: row.status,
            note: rule.action === 'decline_extension' ? value('note') : null,
            meta: { until: row.extensionUntil!.toISOString() },
          });
          break;
        case 'reassign': {
          const assigneeId = value('assigneeId')!;
          if (assigneeId === row.assigneeId && row.status !== 'cancelled') throw invalid('The task is already assigned to this person.');
          const target = await this.assignee(client, actor, assigneeId);
          const chosen = value('deadline');
          let deadline = row.endsAt;
          if (chosen) {
            deadline = new Date(moment(chosen));
            if (deadline <= dbNow) throw invalid('The deadline must be in the future.');
          } else if (deadline <= dbNow) {
            throw invalid('The deadline has passed: give a new one.');
          }
          Object.assign(set, {
            assignee_id: target.id, salon_id: target.salonId, reject_count: 0, previous_status: null,
            hold_until: null, hold_reason: null, cancel_reason: null, remarks: null,
            extension_until: null, extension_reason: null, ends_at: deadline.toISOString(),
          });
          step('assigned', null, {
            fromAssigneeId: row.assigneeId, fromAssigneeName: row.assigneeName,
            toAssigneeId: target.id, toAssigneeName: target.name,
            ...(deadline.getTime() !== row.endsAt.getTime() ? { deadline: deadline.toISOString() } : {}),
          });
          break;
        }
      }

      // D15: completing or cancelling closes a pending extension request.
      if (pending && CLOSES_EXTENSION.has(rule.action)) {
        Object.assign(set, { extension_until: null, extension_reason: null });
        logs.push({ action: 'extension_closed', from: null, to: null, note: null, meta: { until: row.extensionUntil!.toISOString() } });
      }
      return this.write(client, actor, id, set, logs);
    });
  }

  /** A meeting (§2.5, D9, D18): by admin, a cluster or salon manager; starts in the future; members in scope. */
  private async createMeeting(actor: Actor, input: CreateInput): Promise<CalendarEvent> {
    if (actor.role === 'staff') throw forbidden('Staff do not create meetings.');
    const title = cleanTitle(input.title);
    const location = cleanLocation(input.location!);
    const startsAt = moment(input.startsAt!);
    const members = await this.members(this.pool, actor, input.memberIds!);
    const id = randomUUID();
    const result = await this.pool.query<{ id: string | null; future: boolean }>(
      `with ins as (
         insert into calendar_events (id, type, title, description, status, starts_at, ends_at, created_by, location)
         select $1, 'meeting', $2, $3, 'scheduled', $4::timestamptz, $4::timestamptz + make_interval(mins => $5), $6, $7
         where $4::timestamptz > now()
         returning id
       ),
       joined as (
         insert into calendar_meeting_members (event_id, user_id)
         select ins.id, m from ins cross join unnest($8::text[]) as m
       ),
       logged as (
         insert into calendar_event_log (event_id, actor_id, action, to_status, meta)
         select ins.id, $6, 'created', 'scheduled', jsonb_build_object('startsAt', $4::timestamptz, 'members', cardinality($8::text[]))
         from ins
       )
       select (select id from ins) as id, ($4::timestamptz > now()) as future`,
      [id, title, cleanText(input.description), startsAt, input.durationMinutes, actor.id, location, members],
    );
    if (!result.rows[0]?.id) throw invalid('A meeting must start in the future.');
    return this.get(actor, id);
  }

  /**
   * An announcement (§2.6, D10, D18): to all salons (admin) or chosen salons in scope. An event runs
   * on India dates from today on; a notice has no dates: it is published now and shows on that day.
   */
  private async createAnnouncement(actor: Actor, input: CreateInput): Promise<CalendarEvent> {
    if (actor.role === 'staff') throw forbidden('Staff do not post announcements.');
    const kind: AnnouncementKind = input.kind ?? 'event';
    const title = cleanTitle(input.title);
    const description = cleanText(input.description);
    if (!description) throw invalid('An announcement needs a description.');
    if (kind === 'notice' && (input.startDate !== undefined || input.endDate !== undefined)) {
      throw invalid('A notice has no start or end date.');
    }
    checkBadge(kind, input.badge);
    const dates = kind === 'event' ? announcementDates(input.startDate!, input.endDate!, true) : null;
    const audience = await this.audience(actor, input.audienceAll, input.audienceSalonIds);
    const image = input.imageKey ? await this.ownImage(actor, input.imageKey) : null;
    const id = randomUUID();
    if (!dates) {
      await this.pool.query(
        `with ins as (
           insert into calendar_events (id, type, kind, badge, title, description, status, starts_at, ends_at, created_by,
                                        audience_all, audience_salon_ids, image_key, image_name, image_content_type)
           values ($1, 'announcement', 'notice', $10, $2, $3, 'published', now(), now(), $4, $5, $6, $7, $8, $9)
           returning id
         )
         insert into calendar_event_log (event_id, actor_id, action, to_status)
         select id, $4, 'created', 'published' from ins`,
        [id, title, description, actor.id, audience.all, audience.salonIds,
          image?.key ?? null, image?.name ?? null, image?.contentType ?? null, input.badge ?? null],
      );
      return this.get(actor, id);
    }
    await this.pool.query(
      `with ins as (
         insert into calendar_events (id, type, kind, badge, title, description, status, starts_at, ends_at, created_by,
                                      audience_all, audience_salon_ids, image_key, image_name, image_content_type)
         values ($1, 'announcement', 'event', $12, $2, $3, 'scheduled',
                 ($4::date::timestamp at time zone 'Asia/Kolkata'),
                 (($5::date + 1)::timestamp at time zone 'Asia/Kolkata') - interval '1 millisecond',
                 $6, $7, $8, $9, $10, $11)
         returning id
       )
       insert into calendar_event_log (event_id, actor_id, action, to_status, meta)
       select id, $6, 'created', 'scheduled', jsonb_build_object('startDate', $4::text, 'endDate', $5::text) from ins`,
      [id, title, description, dates.start, dates.end, actor.id, audience.all, audience.salonIds,
        image?.key ?? null, image?.name ?? null, image?.contentType ?? null, input.badge ?? null],
    );
    return this.get(actor, id);
  }

  /** Edits a meeting (§2.5): by its creator only, while scheduled and not ended; a new start must be in the future. */
  private async editMeeting(client: PoolClient, actor: Actor, row: Row, who: Set<Who>, dbNow: Date, input: EditInput): Promise<Row> {
    if (!who.has('C')) throw forbidden('Only the person who created this meeting can change it.');
    scheduledAndOpen(row, 'meeting');
    const set: Change = {};
    const changes: Record<string, unknown> = {};
    if (input.title !== undefined) {
      const title = cleanTitle(input.title);
      if (title !== row.title) { set.title = title; changes.title = [row.title, title]; }
    }
    if (input.description !== undefined) {
      const description = cleanText(input.description ?? undefined);
      if (description !== row.description) { set.description = description; changes.description = true; }
    }
    if (input.location !== undefined) {
      const location = cleanLocation(input.location);
      if (location !== row.location) { set.location = location; changes.location = [row.location, location]; }
    }
    const startsAt = input.startsAt !== undefined ? new Date(moment(input.startsAt)) : row.startsAt;
    const minutes = input.durationMinutes ?? Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / 60_000);
    const endsAt = new Date(startsAt.getTime() + minutes * 60_000);
    if (startsAt.getTime() !== row.startsAt.getTime()) {
      if (startsAt <= dbNow) throw invalid('A meeting must start in the future.');
      set.starts_at = startsAt.toISOString();
      changes.startsAt = [row.startsAt.toISOString(), set.starts_at];
    }
    if (endsAt.getTime() !== row.endsAt.getTime()) {
      set.ends_at = endsAt.toISOString();
      changes.durationMinutes = minutes;
    }
    if (input.memberIds !== undefined) {
      const members = await this.members(client, actor, input.memberIds, row.createdBy);
      const before = (row.members ?? []).map((member) => member.id);
      const added = members.filter((member) => !before.includes(member));
      const removed = before.filter((member) => !members.includes(member));
      if (added.length || removed.length) {
        await client.query(
          `with gone as (delete from calendar_meeting_members where event_id = $1 and user_id = any($3::text[]))
           insert into calendar_meeting_members (event_id, user_id) select $1, m from unnest($2::text[]) as m
           on conflict do nothing`,
          [row.id, added, removed],
        );
        changes.members = { added, removed };
      }
    }
    if (!Object.keys(changes).length) return row;
    return this.write(client, actor, row.id, set, [{ action: 'edited', from: null, to: null, note: null, meta: { changes } }]);
  }

  /** Edits an announcement (§2.6): by the poster or admin, while scheduled and not ended. */
  private async editAnnouncement(client: PoolClient, actor: Actor, row: Row, who: Set<Who>, input: EditInput, later: string[]): Promise<Row> {
    const notice = row.kind === 'notice';
    if (!who.has('C') && !who.has('S')) throw forbidden(`Only the person who posted this ${notice ? 'notice' : 'announcement'} can change it.`);
    if (notice) {
      if (row.status !== 'published') throw transition('This notice is revoked: it can only be deleted.');
      if (input.startDate !== undefined || input.endDate !== undefined) throw invalid('A notice has no start or end date.');
    } else {
      scheduledAndOpen(row, 'announcement');
    }
    if (input.imageKey && input.removeImage) throw invalid('Send a new image or remove it, not both.');
    const set: Change = {};
    const changes: Record<string, unknown> = {};
    if (input.title !== undefined) {
      const title = cleanTitle(input.title);
      if (title !== row.title) { set.title = title; changes.title = [row.title, title]; }
    }
    if (input.description !== undefined) {
      const description = cleanText(input.description ?? undefined);
      if (!description) throw invalid('An announcement needs a description.');
      if (description !== row.description) { set.description = description; changes.description = true; }
    }
    if (input.badge !== undefined) {
      checkBadge(row.kind!, input.badge);
      if (input.badge !== row.badge) { set.badge = input.badge; changes.badge = [row.badge, input.badge]; }
    }
    const [startBefore, endBefore] = [indiaDate(row.startsAt), indiaDate(row.endsAt)];
    const start = input.startDate ?? startBefore;
    const end = input.endDate ?? endBefore;
    if (!notice && (start !== startBefore || end !== endBefore)) {
      const dates = announcementDates(start, end, start !== startBefore);
      if (end < todayInKolkata()) throw invalid('An announcement must still be running.');
      set.starts_at = new Date(`${dates.start}T00:00:00+05:30`).toISOString();
      set.ends_at = new Date(new Date(`${dates.end}T00:00:00+05:30`).getTime() + 86_400_000 - 1).toISOString();
      changes.dates = [[startBefore, endBefore], [dates.start, dates.end]];
    }
    if (input.audienceAll !== undefined || input.audienceSalonIds !== undefined) {
      const audience = await this.audience(actor, input.audienceAll ?? false, input.audienceSalonIds);
      const before = row.audienceSalons.map((salon) => salon.id).sort();
      if (audience.all !== Boolean(row.audienceAll) || (audience.salonIds ?? []).join() !== before.join()) {
        set.audience_all = audience.all;
        set.audience_salon_ids = audience.salonIds;
        changes.audience = audience.all ? 'all' : audience.salonIds;
      }
    }
    if (input.imageKey && input.imageKey !== row.imageKey) {
      const image = await this.ownImage(actor, input.imageKey);
      Object.assign(set, { image_key: image.key, image_name: image.name, image_content_type: image.contentType });
      changes.image = 'replaced';
      if (row.imageKey) later.push(row.imageKey);
    } else if (input.removeImage && row.imageKey) {
      Object.assign(set, { image_key: null, image_name: null, image_content_type: null });
      changes.image = 'removed';
      later.push(row.imageKey);
    }
    if (!Object.keys(changes).length) return row;
    return this.write(client, actor, row.id, set, [{ action: 'edited', from: null, to: null, note: null, meta: { changes } }]);
  }

  /**
   * Cancels a meeting (its creator) or an event announcement (its poster or admin), only before it
   * ends (D18); or revokes a notice (its poster or admin), once and for good.
   */
  private async cancelScheduled(
    client: PoolClient,
    actor: Actor,
    row: Row,
    who: Set<Who>,
    input: { action: EventActionName; from: Status } & Partial<Record<ActionField, string>>,
  ): Promise<Row> {
    if (row.kind === 'notice') {
      if (input.action !== 'revoke') throw transition('A notice can only be revoked.');
      if (row.status !== input.from) throw conflict(`This notice is now ${row.status}.`, toEvent(row, actor));
      const extra = Object.keys(input).filter((key) => !['action', 'from', 'reason'].includes(key) && input[key as ActionField] !== undefined);
      if (extra.length) throw invalid(`Revoking does not take ${extra.join(', ')}.`);
      if (!scheduledOwner(row, who)) throw forbidden('Only the person who posted this notice can revoke it.');
      if (row.status !== 'published') throw transition('This notice is already revoked.');
      const reason = input.reason?.trim() || null;
      return this.write(client, actor, row.id, { status: 'revoked', cancel_reason: reason }, [
        { action: 'revoke', from: 'published', to: 'revoked', note: reason },
      ]);
    }
    const noun = row.type === 'meeting' ? 'meeting' : 'announcement';
    if (input.action !== 'cancel') throw transition(`A ${noun} can only be cancelled.`);
    if (row.status !== input.from) throw conflict(`This ${noun} is now ${row.status}.`, toEvent(row, actor));
    const extra = Object.keys(input).filter((key) => !['action', 'from', 'reason'].includes(key) && input[key as ActionField] !== undefined);
    if (extra.length) throw invalid(`Cancelling does not take ${extra.join(', ')}.`);
    if (!scheduledOwner(row, who)) throw forbidden(`Only the person who created this ${noun} can cancel it.`);
    scheduledAndOpen(row, noun);
    const reason = input.reason?.trim() || null;
    return this.write(client, actor, row.id, { status: 'cancelled', cancel_reason: reason }, [
      { action: 'cancel', from: 'scheduled', to: 'cancelled', note: reason },
    ]);
  }

  /** The caller acknowledges an announcement made for them (not their own; not once revoked or cancelled). Once only. */
  async acknowledge(actor: Actor, id: string): Promise<CalendarEvent> {
    const row = await this.find(this.pool, actor, id);
    if (!row) throw notFound();
    if (row.type !== 'announcement') throw invalid('Only an announcement can be acknowledged.');
    if (actor.role === 'admin' || row.createdBy === actor.id) throw forbidden('You posted this, so there is nothing to acknowledge.');
    if (row.status === 'revoked' || row.status === 'cancelled') throw transition(`This ${row.kind === 'notice' ? 'notice' : 'announcement'} was withdrawn.`);
    // Logged once, with the acknowledgement (History shows it); the announcement itself does not change.
    await this.pool.query(
      `with ack as (
         insert into calendar_acknowledgements (event_id, user_id) values ($1, $2)
         on conflict do nothing
         returning event_id
       )
       insert into calendar_event_log (event_id, actor_id, action)
       select event_id, $2, 'acknowledged' from ack`,
      [id, actor.id],
    );
    return this.present(row, actor);
  }

  /**
   * Who an announcement is for: everyone still active who can see it (staff, salon managers and cluster
   * managers with Notices, in its salons) but its poster, and anyone who already acknowledged it.
   */
  private async acknowledgement(row: Row, actor: Actor): Promise<NonNullable<CalendarEvent['acknowledgement']>> {
    const tracker = actor.role === 'admin' || row.createdBy === actor.id;
    const withdrawn = row.status === 'revoked' || row.status === 'cancelled';
    if (!tracker) {
      const mine = await this.pool.query<{ at: Date }>(
        'select acknowledged_at as at from calendar_acknowledgements where event_id = $1 and user_id = $2',
        [row.id, actor.id],
      );
      const at = mine.rows[0]?.at.toISOString() ?? null;
      return { mine: at, canAcknowledge: !at && !withdrawn, tracking: null };
    }
    const people = await this.pool.query<{ id: string; name: string; role: string; at: Date | null }>(
      `select u.id, u.name, u.role, a.acknowledged_at as at
       from calendar_events e
       join users u on u.id is distinct from e.created_by
       left join calendar_acknowledgements a on a.event_id = e.id and a.user_id = u.id
       where e.id = $1
         and (a.user_id is not null or (
           u.active and u.role in ('staff', 'manager', 'cluster')
           and exists (select 1 from role_menus rm where rm.role = u.role and rm.menu = 'notices')
           and exists (
             select 1 from salons s
             where s.archived = false
               and (e.audience_all or s.id = any(e.audience_salon_ids))
               and ((u.role = 'staff' and s.id = u.salon_id)
                 or (u.role = 'manager' and s.manager_id = u.id)
                 or (u.role = 'cluster' and s.cluster_id = u.id)))))
       order by a.acknowledged_at is null, a.acknowledged_at, u.name`,
      [row.id],
    );
    const list = people.rows.map((p) => ({ id: p.id, name: p.name, role: p.role, at: p.at?.toISOString() ?? null }));
    return {
      mine: null,
      canAcknowledge: false,
      tracking: { done: list.filter((p) => p.at).length, total: list.length, people: list },
    };
  }

  /**
   * Deletes an event (P9): a task by its creator or admin once cancelled; a meeting by its creator;
   * an event announcement by its poster or admin; a notice by its poster or admin once revoked.
   */
  async remove(actor: Actor, id: string): Promise<{ id: string }> {
    const result = await this.pool.query<{ imageKey: string | null }>(
      `delete from calendar_events e
       where e.id = $3
         and ((e.type = 'task' and ($2::text = 'admin' or e.created_by = $1::text)
               and ${EFFECTIVE_STATUS} in (${DELETABLE_STATUSES.map((status) => `'${status}'`).join(', ')}))
           or (e.type = 'meeting' and e.created_by = $1::text)
           or (e.type = 'announcement' and ($2 = 'admin' or e.created_by = $1::text)
               and (e.kind <> 'notice' or e.status = 'revoked')))
       returning e.image_key as "imageKey"`,
      [actor.id, actor.role, id],
    );
    if (result.rowCount) {
      const key = result.rows[0]?.imageKey;
      if (key) await this.deleteFile(key);
      return { id };
    }
    const event = await this.get(actor, id);
    if (event.kind === 'notice' && (event.createdBy?.id === actor.id || actor.role === 'admin')) {
      throw transition('Only a revoked notice can be deleted. Revoke it first.');
    }
    if (event.type !== 'task' || (event.createdBy?.id !== actor.id && actor.role !== 'admin')) {
      throw forbidden(`Only the person who created this ${event.kind ?? event.type} can delete it.`);
    }
    throw transition('Only a cancelled task can be deleted. Cancel it first.');
  }

  /** An announcement image (§2.6): JPEG, PNG or WebP up to 2 MB, typed from its bytes, stored under the uploader. */
  async upload(actor: Actor, input: { buffer: Buffer; filename: string }): Promise<{ key: string; name: string; contentType: string }> {
    if (actor.role === 'staff') throw forbidden('Staff do not post announcements.');
    if (!eventTypes(actor).includes('announcement')) throw forbidden('Your role does not have Notices.');
    if (input.buffer.length > IMAGE_MAX_BYTES) {
      throw error(ErrorCodes.FILE_TOO_LARGE, HttpStatus.PAYLOAD_TOO_LARGE, 'An image can be at most 2 MB.');
    }
    const detected = sniffFile(input.buffer, input.filename);
    if (!detected || !IMAGE_TYPES.has(detected.contentType)) {
      throw error(ErrorCodes.INVALID_IMAGE, HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'Use a JPEG, PNG or WebP image.');
    }
    const key = `calendar/${actor.id}/${randomUUID()}.${detected.extension}`;
    const name = safeFilename(input.filename);
    await this.files.put(key, input.buffer, {
      contentType: detected.contentType,
      contentLength: input.buffer.length,
      contentDisposition: `inline; filename="${name}"`,
      metadata: { originalname: name },
    });
    return { key, name, contentType: detected.contentType };
  }

  /**
   * Runs `work` on one visible event inside a transaction, after writing down what time has done to it
   * (a task's ended hold or passed deadline), with the row locked. `dbNow` is the database clock (D10).
   * Files `work` lists in `later` are deleted after the commit (best effort).
   */
  private async inEvent(actor: Actor, id: string, work: Work): Promise<CalendarEvent> {
    const later: string[] = [];
    const client = await this.pool.connect();
    let saved: Row;
    try {
      await client.query('begin');
      await settleTasks(client, id);
      const locked = await client.query<Row & { dbNow: Date }>(
        `select ${COLUMNS}, now() as "dbNow"
         from calendar_events e ${JOINS}
         where e.id = $4 and ${visible(actor)}
         for update of e`,
        [actor.id, actor.role, actor.salonIds, id],
      );
      const row = locked.rows[0];
      if (!row) throw notFound();
      saved = await work(client, row, whoOn(row, actor.id, actor.role === 'admin'), row.dbNow, later);
      // A group's progress is read in the same statement as the write, so before it: read it again.
      if (saved.groupId) saved = (await this.find(client, actor, saved.id)) ?? saved;
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    for (const key of later) await this.deleteFile(key);
    return this.present(saved, actor);
  }

  /** The API shape, with a 15-minute signed link for an announcement image (the key never leaves the server). */
  private async present(row: Row, actor: Actor): Promise<CalendarEvent> {
    const event = toEvent(row, actor);
    if (row.type === 'announcement') event.acknowledgement = await this.acknowledgement(row, actor);
    if (row.imageKey) {
      const url = await this.files.signedUrl(row.imageKey, { expiresIn: '15m', filename: row.imageName ?? undefined, disposition: 'inline' });
      event.image = { url, name: row.imageName ?? 'image', contentType: row.imageContentType ?? 'image/jpeg' };
    }
    return event;
  }

  /** Meeting members (§2.5): each one active and invitable by the caller; the creator always included. */
  private async members(db: Pool | PoolClient, actor: Actor, memberIds: string[], creatorId: string | null = actor.id): Promise<string[]> {
    const wanted = [...new Set([...memberIds, ...(creatorId ? [creatorId] : [])])];
    const result = await db.query<{ id: string; allowed: boolean }>(
      `select u.id, ${INVITABLE} as allowed from users u where u.id = any($4::text[])`,
      [actor.id, actor.role, actor.salonIds, wanted],
    );
    const found = new Map(result.rows.map((row) => [row.id, row.allowed]));
    const missing = wanted.filter((id) => !found.has(id));
    if (missing.length) throw invalid('Choose active people to invite.');
    // The creator stays a member even if the caller editing is someone else (never the case today: creators edit).
    const outside = wanted.filter((id) => !found.get(id) && id !== creatorId);
    if (outside.length) throw outOfScope('You cannot invite some of these people.');
    return wanted;
  }

  /** An announcement's audience (D10): all salons (admin only), or chosen salons within the caller's scope. */
  private async audience(actor: Actor, all: boolean | undefined, salonIds: string[] | undefined): Promise<{ all: boolean; salonIds: string[] | null }> {
    if (all) {
      if (actor.role !== 'admin') throw outOfScope('Only admin can post to all salons.');
      if (salonIds?.length) throw invalid('Choose all salons or a list of salons, not both.');
      return { all: true, salonIds: null };
    }
    const chosen = [...new Set(salonIds ?? [])].sort();
    if (!chosen.length) throw invalid('Choose at least one salon.');
    if (actor.role === 'admin') {
      const result = await this.pool.query<{ id: string }>('select id from salons where id = any($1::text[]) and archived = false', [chosen]);
      if (result.rows.length !== chosen.length) throw invalid('Choose salons that exist.');
    } else if (chosen.some((id) => !actor.salonIds.includes(id))) {
      throw outOfScope('You can post only to your own salons.');
    }
    return { all: false, salonIds: chosen };
  }

  /** An image the caller uploaded (never someone else's key). */
  private async ownImage(actor: Actor, key: string): Promise<{ key: string; name: string; contentType: string }> {
    if (!key.startsWith(`calendar/${actor.id}/`) || key.includes('..')) throw invalid('That image does not belong to you.');
    if (!await this.files.exists(key)) throw invalid('That uploaded image does not exist.');
    const stat = await this.files.stat(key);
    if (!IMAGE_TYPES.has(stat.contentType)) throw invalid('That upload is not an image.');
    return { key, name: stat.metadata.originalname || key.split('/').pop() || 'image', contentType: stat.contentType };
  }

  private async deleteFile(key: string): Promise<void> {
    try {
      await this.files.delete(key);
    } catch (failure) {
      this.logger.error(`calendar image cleanup failed for ${key}`, failure);
    }
  }

  /** Applies a change and its log entries in one statement, returning the saved row. */
  private async write(client: PoolClient, actor: Actor, id: string, set: Change, logs: LogEntry[]): Promise<Row> {
    const params: unknown[] = [id, actor.id];
    const assignments = Object.entries(set).map(([column, value]) => {
      params.push(value);
      return `${column} = $${params.length}::${CASTS[column]}`;
    });
    const at = params.length;
    params.push(
      logs.map((log) => log.action),
      logs.map((log) => log.from),
      logs.map((log) => log.to),
      logs.map((log) => log.note),
      logs.map((log) => JSON.stringify(log.meta ?? {})),
    );
    const result = await client.query<Row>(
      `with moved as (
         update calendar_events e
         set ${[...assignments, 'updated_at = now()'].join(', ')}
         where e.id = $1
         returning e.*
       ),
       logged as (
         insert into calendar_event_log (event_id, actor_id, action, from_status, to_status, note, meta)
         select m.id, $2, x.action, x.from_status, x.to_status, x.note, x.meta::jsonb
         from moved m
         cross join unnest($${at + 1}::text[], $${at + 2}::text[], $${at + 3}::text[], $${at + 4}::text[], $${at + 5}::text[])
              with ordinality as x(action, from_status, to_status, note, meta, ord)
         order by x.ord
       )
       select ${COLUMNS} from moved e ${JOINS}`,
      params,
    );
    return result.rows[0]!;
  }

  /** Someone the caller may assign to (D3), with the task's salon (D13). */
  private async assignee(client: PoolClient, actor: Actor, userId: string) {
    const result = await client.query<{ id: string; name: string; active: boolean; allowed: boolean; salonId: string | null }>(
      `select u.id, u.name, u.active, ${ASSIGNABLE} as allowed, ${TASK_SALON} as "salonId"
       from users u where u.id = $4`,
      [actor.id, actor.role, actor.salonIds, userId],
    );
    const target = result.rows[0];
    if (!target || !target.active) throw invalid('Choose an active person to assign the task to.');
    if (!target.allowed) throw outOfScope('You cannot assign a task to this person.');
    return target;
  }

  private async find(db: Pool | PoolClient, actor: Actor, id: string): Promise<Row | undefined> {
    const result = await db.query<Row>(
      `select ${COLUMNS} from calendar_events e ${JOINS} where e.id = $4 and ${visible(actor)}`,
      [actor.id, actor.role, actor.salonIds, id],
    );
    return result.rows[0];
  }
}

/** The API shape of an event, with what the caller may do to it (D12). */
function toEvent(row: Row, actor: Actor): CalendarEvent {
  const who = whoOn(row, actor.id, actor.role === 'admin');
  const task = row.type === 'task';
  let permissions: CalendarEvent['permissions'];
  if (task) {
    const status = row.status as TaskStatus;
    const state = { status, createdBy: row.createdBy, assigneeId: row.assigneeId, extensionPending: row.extensionUntil !== null };
    const owner = who.has('C') || who.has('S');
    permissions = {
      canEdit: owner && EDITABLE_STATUSES.includes(status),
      canDelete: owner && DELETABLE_STATUSES.includes(status),
      actions: allowedRules(state, who).map((rule) => ({ action: rule.action, label: rule.label, fields: fieldsOf(rule, who) })),
    };
  } else if (row.kind === 'notice') {
    // A notice: edit and revoke while published; delete only once revoked (revoking is final).
    const owner = scheduledOwner(row, who);
    const published = row.status === 'published';
    permissions = {
      canEdit: owner && published,
      canDelete: owner && !published,
      actions: owner && published ? [{ action: 'revoke', label: 'Revoke notice', fields: { reason: 'optional' } }] : [],
    };
  } else {
    const owner = scheduledOwner(row, who);
    const open = row.status === 'scheduled' && row.phase !== 'ended';
    permissions = {
      canEdit: owner && open,
      canDelete: owner,
      actions: owner && open
        ? [{ action: 'cancel', label: row.type === 'meeting' ? 'Cancel meeting' : 'Cancel announcement', fields: { reason: 'optional' } }]
        : [],
    };
  }
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    description: row.description,
    status: row.status,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    createdBy: row.createdBy ? { id: row.createdBy, name: row.createdByName ?? 'Someone', role: row.createdByRole ?? '' } : null,
    assignee: row.assigneeId ? { id: row.assigneeId, name: row.assigneeName ?? 'Someone', role: row.assigneeRole ?? '' } : null,
    salon: row.salonId ? { id: row.salonId, name: row.salonName ?? '' } : null,
    priority: row.priority,
    rejectCount: row.rejectCount,
    // A hold whose date has passed reads as over, before the job writes it down.
    hold: row.status === 'on_hold' && row.holdUntil ? { until: row.holdUntil.toISOString(), reason: row.holdReason } : null,
    cancelReason: ['cancel_requested', 'cancelled', 'revoked'].includes(row.status) ? row.cancelReason : null,
    remarks: row.remarks,
    extension: row.extensionUntil ? { until: row.extensionUntil.toISOString(), reason: row.extensionReason ?? '' } : null,
    phase: row.phase,
    kind: row.kind,
    badge: row.type === 'announcement' ? row.badge : null,
    location: row.location,
    members: row.members,
    group: row.groupId && row.groupTasks && (who.has('C') || who.has('S'))
      ? {
          id: row.groupId,
          total: row.groupTasks.length,
          done: row.groupTasks.filter((task) => task.status === 'completed').length,
          tasks: row.groupTasks.map((task) => ({
            id: task.id,
            assignee: task.assigneeId ? { id: task.assigneeId, name: task.assigneeName ?? 'Someone' } : null,
            status: task.status,
            // Each person's own deadline: Give more time moves one task only.
            deadline: new Date(task.endsAt).toISOString(),
          })),
        }
      : null,
    audience: row.type === 'announcement' ? { all: Boolean(row.audienceAll), salons: row.audienceSalons } : null,
    image: null,
    acknowledgement: null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    permissions,
  };
}

/** Who may change a meeting (its creator) or an announcement (its poster, or admin). */
function scheduledOwner(row: Row, who: ReadonlySet<Who>): boolean {
  return who.has('C') || (row.type === 'announcement' && who.has('S'));
}

/** A meeting or announcement can change only while scheduled and before it ends (D18). */
function scheduledAndOpen(row: Row, noun: string): void {
  if (row.status !== 'scheduled') throw transition(`This ${noun} is cancelled.`);
  if (row.phase === 'ended') throw transition(`This ${noun} has ended: it can only be deleted.`);
}

/** Only the fields this type takes (§2.8). */
function onlyFields(input: object, allowed: readonly string[]): void {
  const extra = Object.entries(input).filter(([key, value]) => value !== undefined && !allowed.includes(key)).map(([key]) => key);
  if (extra.length) throw invalid(`These fields do not apply here: ${extra.join(', ')}.`);
}

function cleanLocation(value: string): string {
  const location = value.trim();
  if (!location) throw invalid('Say where the meeting is: a place or a link.');
  return location;
}

/** A badge belongs to one announcement kind: notice badges on notices, event badges on events. */
function checkBadge(kind: AnnouncementKind, badge: Badge | null | undefined): void {
  if (!badge) return;
  const list: readonly string[] = kind === 'notice' ? NOTICE_BADGES : EVENT_BADGES;
  if (!list.includes(badge)) throw invalid(kind === 'notice' ? 'That badge is for an event, not a notice.' : 'That badge is for a notice, not an event.');
}

/** An announcement's India dates (§2.6, D18): real, in order, at most 31 days, starting today or later when `fresh`. */
function announcementDates(start: string, end: string, fresh: boolean): { start: string; end: string } {
  if (!isDate(start) || !isDate(end)) throw invalid('Use real dates (YYYY-MM-DD).');
  if (end < start) throw invalid('The end date cannot be before the start date.');
  if (daysBetween(start, end) + 1 > MAX_ANNOUNCEMENT_DAYS) throw invalid(`An announcement runs for at most ${MAX_ANNOUNCEMENT_DAYS} days.`);
  if (fresh && start < todayInKolkata()) throw invalid('An announcement must start today or later.');
  return { start, end };
}

/** The India date of a moment. */
function indiaDate(at: Date): string {
  return todayInKolkata(at);
}

function cleanTitle(value: string): string {
  const title = value.trim();
  if (!title) throw invalid('The title cannot be empty.');
  return title;
}

function cleanText(value: string | undefined): string | null {
  return value?.trim() || null;
}

/** A moment the database will read the same way (the DTO already checked its shape). */
function moment(value: string): string {
  if (Number.isNaN(Date.parse(value))) throw invalid('Use a real date and time.');
  return value;
}

const STATUS_LABELS: Record<TaskStatus, string> = {
  assigned: 'assigned',
  in_progress: 'in progress',
  on_review: 'on review',
  on_hold: 'on hold',
  cancel_requested: 'waiting on a cancel request',
  completed: 'completed',
  cancelled: 'cancelled',
  failed: 'failed',
};
function statusLabel(status: Status): string {
  return STATUS_LABELS[status as TaskStatus] ?? status;
}

const FIELD_LABELS: Record<ActionField, string> = {
  note: 'A note',
  remarks: 'Remarks',
  reason: 'A reason',
  holdUntil: 'The hold date',
  holdReason: 'A reason for the hold',
  until: 'The new date',
  deadline: 'The deadline',
  assigneeId: 'The person',
};
function fieldLabel(field: ActionField): string {
  return FIELD_LABELS[field];
}

function error(code: ErrorCode, status: HttpStatus, message: string, details?: unknown): HttpException {
  return new HttpException({ code, message, details: details ?? { message: [message] } }, status);
}
function invalid(message: string) {
  return error(ErrorCodes.VALIDATION, HttpStatus.BAD_REQUEST, message);
}
function transition(message: string) {
  return error(ErrorCodes.INVALID_TRANSITION, HttpStatus.BAD_REQUEST, message);
}
function forbidden(message: string) {
  return error(ErrorCodes.FORBIDDEN, HttpStatus.FORBIDDEN, message);
}
function outOfScope(message: string) {
  return error(ErrorCodes.OUT_OF_SCOPE, HttpStatus.FORBIDDEN, message);
}
function notFound() {
  return error(ErrorCodes.NOT_FOUND, HttpStatus.NOT_FOUND, 'That event does not exist.');
}
/** 409 with the event as it stands, so the screen can show it. */
function conflict(message: string, event: CalendarEvent) {
  return error(ErrorCodes.CONFLICT, HttpStatus.CONFLICT, message, { event });
}
