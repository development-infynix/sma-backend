import { sql } from 'drizzle-orm';
import { bigserial, boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { salons, users } from './organization.js';

/**
 * The calendar (calendar-module.md §2.7): tasks, meetings and announcements in one table, told
 * apart by `type`. Task columns are null on the other types, and so on; checks pin each shape.
 */
export const calendarEvents = pgTable(
  'calendar_events',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    status: text('status').notNull(),
    /** Task: when it was assigned. Meeting: its start. Announcement: its first India day, 00:00. */
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    /** Task: the deadline. Meeting: its end. Announcement: the end of its last India day. */
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),

    // Task
    assigneeId: text('assignee_id').references(() => users.id, { onDelete: 'set null' }),
    /** The assignee's salon when assigned (D13), kept for scope; null for a cluster manager. */
    salonId: text('salon_id').references(() => salons.id, { onDelete: 'set null' }),
    priority: text('priority'),
    /** Tasks made together for several people share it (one task each); null for a single task. */
    groupId: text('group_id'),
    rejectCount: integer('reject_count').notNull().default(0),
    /** Where `resume`, `decline_cancel` and `withdraw_cancel` return to. */
    previousStatus: text('previous_status'),
    holdReason: text('hold_reason'),
    holdUntil: timestamp('hold_until', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    remarks: text('remarks'),
    /** A pending extension request when set (one at a time). */
    extensionUntil: timestamp('extension_until', { withTimezone: true }),
    extensionReason: text('extension_reason'),

    // Meeting
    location: text('location'),

    // Announcement
    /** An announcement's kind: `notice` (no dates; published or revoked) or `event` (dated). Null otherwise. */
    kind: text('kind'),
    /** An announcement's badge: a notice's (warning, urgent, …) or an event's (offer, contest, …), each colour-coded. Null = no badge, and null on tasks/meetings. */
    badge: text('badge'),
    audienceAll: boolean('audience_all'),
    audienceSalonIds: text('audience_salon_ids').array(),
    imageKey: text('image_key'),
    imageName: text('image_name'),
    imageContentType: text('image_content_type'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('calendar_events_image_key_unique').on(table.imageKey),
    index('calendar_events_type_ends_at_idx').on(table.type, table.endsAt),
    index('calendar_events_starts_at_idx').on(table.startsAt),
    index('calendar_events_assignee_id_idx').on(table.assigneeId),
    index('calendar_events_group_id_idx').on(table.groupId),
    index('calendar_events_created_by_idx').on(table.createdBy),
    index('calendar_events_salon_id_idx').on(table.salonId),
    // The background job's two scans (§2.3): overdue open tasks, and holds that have ended.
    index('calendar_events_open_deadline_idx').on(table.endsAt).where(sql`${table.status} in ('assigned', 'in_progress')`),
    index('calendar_events_hold_until_idx').on(table.holdUntil).where(sql`${table.status} = 'on_hold'`),
    check('calendar_events_type_check', sql`${table.type} in ('task', 'meeting', 'announcement')`),
    check('calendar_events_title_check', sql`length(trim(${table.title})) between 1 and 200`),
    check('calendar_events_description_check', sql`${table.description} is null or length(${table.description}) <= 5000`),
    check('calendar_events_window_check', sql`${table.endsAt} >= ${table.startsAt}`),
    check(
      'calendar_events_status_check',
      sql`(${table.type} = 'task' and ${table.status} in
             ('assigned', 'in_progress', 'on_review', 'on_hold', 'cancel_requested', 'completed', 'cancelled', 'failed'))
       or (${table.type} = 'meeting' and ${table.status} in ('scheduled', 'cancelled'))
       or (${table.type} = 'announcement' and ${table.kind} = 'event' and ${table.status} in ('scheduled', 'cancelled'))
       or (${table.type} = 'announcement' and ${table.kind} = 'notice' and ${table.status} in ('published', 'revoked'))`,
    ),
    // Each type carries its own columns and none of the others'. (assignee_id may be null only
    // after the user row itself is deleted; accounts are deactivated, not deleted.)
    check(
      'calendar_events_shape_check',
      sql`(${table.type} = 'task' and ${table.priority} in ('low', 'normal', 'high') and ${table.kind} is null
            and ${table.location} is null and ${table.audienceAll} is null and ${table.audienceSalonIds} is null
            and ${table.imageKey} is null)
       or (${table.type} = 'meeting' and ${table.location} is not null and ${table.assigneeId} is null and ${table.kind} is null
            and ${table.priority} is null and ${table.audienceAll} is null and ${table.audienceSalonIds} is null
            and ${table.imageKey} is null)
       or (${table.type} = 'announcement' and ${table.kind} in ('notice', 'event') and ${table.audienceAll} is not null
            and (${table.audienceAll} or coalesce(cardinality(${table.audienceSalonIds}), 0) > 0)
            and ${table.assigneeId} is null and ${table.priority} is null and ${table.location} is null)`,
    ),
    check('calendar_events_reject_count_check', sql`${table.rejectCount} >= 0`),
    // On hold ⇔ a hold date; on hold or cancel requested ⇒ somewhere to return to.
    check(
      'calendar_events_hold_check',
      sql`(${table.status} = 'on_hold') = (${table.holdUntil} is not null)
       and (${table.status} not in ('on_hold', 'cancel_requested') or ${table.previousStatus} is not null)`,
    ),
    check(
      'calendar_events_extension_check',
      sql`(${table.extensionUntil} is null) = (${table.extensionReason} is null)`,
    ),
    // A badge belongs to its announcement kind: notices carry notice badges, events carry event badges.
    check(
      'calendar_events_badge_check',
      sql`${table.badge} is null or (${table.type} = 'announcement' and (
            (${table.kind} = 'notice' and ${table.badge} in
             ('warning', 'urgent', 'reminder', 'instruction', 'policy-update', 'congratulations', 'achievements'))
            or (${table.kind} = 'event' and ${table.badge} in
             ('offer', 'celebration', 'contest', 'training', 'launch', 'holiday', 'closure'))))`,
    ),
    check(
      'calendar_events_image_check',
      sql`(${table.imageKey} is null and ${table.imageName} is null and ${table.imageContentType} is null)
       or (${table.imageKey} is not null and ${table.imageName} is not null and ${table.imageContentType} is not null)`,
    ),
  ],
);

/** A meeting's members (the creator is always one). */
export const calendarMeetingMembers = pgTable(
  'calendar_meeting_members',
  {
    eventId: text('event_id').notNull().references(() => calendarEvents.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.eventId, table.userId] }),
    index('calendar_meeting_members_user_id_idx').on(table.userId),
  ],
);

/** Every step of every event (§2.4), written in the same statement as the change. Actor null: the job. */
export const calendarEventLog = pgTable(
  'calendar_event_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    eventId: text('event_id').notNull().references(() => calendarEvents.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    note: text('note'),
    meta: jsonb('meta').notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('calendar_event_log_event_idx').on(table.eventId, table.id.desc())],
);

/** Who has acknowledged an announcement, and when: one row a person, never changed. */
export const calendarAcknowledgements = pgTable(
  'calendar_acknowledgements',
  {
    eventId: text('event_id').notNull().references(() => calendarEvents.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.eventId, table.userId] })],
);
