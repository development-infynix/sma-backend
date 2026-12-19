import { boolean, check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { salons, users } from './organization.js';

/** On the files disk; served as short-lived links. */
export type EntryPhoto = { key: string; name: string; contentType: string };

/**
 * A contest (docs/contests.md): tasks to sell products or services, completed by each participant on their own,
 * for points. Who may join follows `kind`: product, the salon managers and staff; service, staff only.
 */
export const contests = pgTable(
  'contests',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    kind: text('kind').notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    /** HH:MM, India time. It is live through the end minute. */
    startTime: text('start_time').notNull().default('00:00'),
    endTime: text('end_time').notNull().default('23:59'),
    /** Until when people can join, through that minute. */
    joinBy: date('join_by').notNull(),
    joinTime: text('join_time').notNull().default('23:59'),
    /** Its own points (0: none); null: the default in Rewards, Applications. */
    points: integer('points'),
    description: text('description').notNull().default(''),
    /** False: ended early. Over or not started yet comes from the dates. */
    active: boolean('active').notNull().default(true),
    /** The host paused it: nobody joins, leaves, submits or takes back work. */
    onHold: boolean('on_hold').notNull().default(false),
    createdBy: text('created_by').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('contests_active_end_idx').on(table.active, table.endDate),
    check('contests_kind_check', sql`${table.kind} in ('product', 'service')`),
    check('contests_dates_check', sql`${table.endDate} >= ${table.startDate}`),
    check(
      'contests_times_check',
      sql`${table.startTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and ${table.endTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        and (${table.endDate} > ${table.startDate} or ${table.endTime} > ${table.startTime})`,
    ),
    check(
      'contests_join_check',
      sql`${table.joinTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        and (${table.joinBy} < ${table.endDate} or (${table.joinBy} = ${table.endDate} and ${table.joinTime} <= ${table.endTime}))`,
    ),
    check('contests_points_check', sql`${table.points} is null or ${table.points} >= 0`),
  ],
);

/** One thing to sell, and how many, for each participant. */
export const contestTasks = pgTable(
  'contest_tasks',
  {
    id: text('id').primaryKey(),
    contestId: text('contest_id').notNull().references(() => contests.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    /** The product or service, e.g. "Argan shampoo". */
    title: text('title').notNull(),
    targetQty: integer('target_qty').notNull(),
    /** Product contests: what it looks like, if the host added it. */
    image: jsonb('image').$type<EntryPhoto>(),
  },
  (table) => [
    index('contest_tasks_contest_idx').on(table.contestId, table.position),
    check('contest_tasks_target_check', sql`${table.targetQty} between 1 and 9999`),
  ],
);

/** Where it runs. No rows: every salon, ones added later too. */
export const contestSalons = pgTable(
  'contest_salons',
  {
    contestId: text('contest_id').notNull().references(() => contests.id, { onDelete: 'cascade' }),
    salonId: text('salon_id').notNull().references(() => salons.id),
  },
  (table) => [primaryKey({ columns: [table.contestId, table.salonId] })],
);

/** Who joined. Someone the host removed keeps their row, so only the host can bring them back. */
export const contestParticipants = pgTable(
  'contest_participants',
  {
    contestId: text('contest_id').notNull().references(() => contests.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id),
    /** Theirs when they joined. */
    salonId: text('salon_id').notNull().references(() => salons.id),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedBy: text('removed_by').references(() => users.id),
    /** The whole contest, sent in once every task is done. Null: still working on it. */
    state: text('state'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    decidedBy: text('decided_by').references(() => users.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    /** Why it was last rejected; kept while it is sent in again. */
    reason: text('reason').notNull().default(''),
  },
  (table) => [
    primaryKey({ columns: [table.contestId, table.userId] }),
    index('contest_participants_user_idx').on(table.userId),
    check('contest_participants_state_check', sql`${table.state} in ('sent', 'verified', 'rejected') and (${table.state} <> 'rejected' or ${table.reason} <> '')`),
    check(
      'contest_participants_decided_check',
      sql`(${table.state} is null) = (${table.submittedAt} is null)
        and coalesce(${table.state} in ('verified', 'rejected'), false) = (${table.decidedBy} is not null) and (${table.decidedBy} is null) = (${table.decidedAt} is null)`,
    ),
    check('contest_participants_removed_check', sql`(${table.removedAt} is null) = (${table.removedBy} is null)`),
  ],
);

/** A person's proof that they completed a task: pending until the whole contest is checked. */
export const contestEntries = pgTable(
  'contest_entries',
  {
    id: text('id').primaryKey(),
    contestId: text('contest_id').notNull().references(() => contests.id, { onDelete: 'cascade' }),
    salonId: text('salon_id').notNull().references(() => salons.id),
    /** The service keeps a task that has work; the cascade is for deleting a whole contest. */
    taskId: text('task_id').notNull().references(() => contestTasks.id, { onDelete: 'cascade' }),
    /** Whose work it is. */
    userId: text('user_id').notNull().references(() => users.id),
    /** The day it was sent in. */
    date: date('date').notNull(),
    note: text('note').notNull().default(''),
    /** The proof: images, PDF, Excel and the like. */
    photos: jsonb('photos').$type<EntryPhoto[]>().notNull().default([]),
    status: text('status').notNull().default('pending'),
    verifiedBy: text('verified_by').references(() => users.id),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('contest_entries_contest_user_idx').on(table.contestId, table.userId),
    index('contest_entries_contest_salon_idx').on(table.contestId, table.salonId),
    index('contest_entries_status_idx').on(table.status),
    // A task is completed once; after a rejection it can be sent in again.
    uniqueIndex('contest_entries_once_idx').on(table.taskId, table.userId).where(sql`${table.status} <> 'rejected'`),
    check('contest_entries_status_check', sql`${table.status} in ('pending', 'verified', 'rejected')`),
    check(
      'contest_entries_verified_check',
      sql`(${table.status} = 'pending') = (${table.verifiedBy} is null) and (${table.verifiedBy} is null) = (${table.verifiedAt} is null)`,
    ),
  ],
);
