import { boolean, check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { salons, users } from './organization.js';

/**
 * One salon's checklist for one day (India date). Made on the first tick; the day's items are
 * copied into `record_items` then, so later list edits never change it (BR-16).
 */
export const records = pgTable(
  'records',
  {
    id: text('id').primaryKey(),
    salonId: text('salon_id').notNull().references(() => salons.id),
    date: date('date').notNull(),
    /** Who started it: the salon's manager at the time. */
    managerId: text('manager_id').references(() => users.id),
    status: text('status').notNull().default('open'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedBy: text('submitted_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('records_salon_date_unique').on(table.salonId, table.date),
    index('records_date_idx').on(table.date),
    check('records_status_check', sql`${table.status} in ('open', 'submitted')`),
    check(
      'records_submitted_check',
      sql`(${table.status} = 'submitted') = (${table.submittedAt} is not null)`,
    ),
  ],
);

/** A list of a day that its manager submitted; it can no longer change. The day is submitted
 * once every one of its lists is. */
export const recordListSubmissions = pgTable(
  'record_list_submissions',
  {
    recordId: text('record_id').notNull().references(() => records.id, { onDelete: 'cascade' }),
    listId: text('list_id').notNull(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
    submittedBy: text('submitted_by').notNull().references(() => users.id),
  },
  (table) => [primaryKey({ columns: [table.recordId, table.listId] })],
);

/**
 * The two approval levels of a submitted salon day: the cluster manager first, then admin
 * (admin alone when the salon has no cluster manager). One row per level once approved.
 */
export const recordApprovals = pgTable(
  'record_approvals',
  {
    recordId: text('record_id').notNull().references(() => records.id, { onDelete: 'cascade' }),
    level: text('level').notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
    approvedBy: text('approved_by').notNull().references(() => users.id),
    /** A cluster approval made while admin approval was off: the day is fully approved (2026-12-04). */
    final: boolean('final').notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.recordId, table.level] }),
    check('record_approvals_level_check', sql`${table.level} in ('cluster', 'admin')`),
  ],
);

/**
 * A submitted salon day rejected by whoever's turn it was to approve it (the cluster manager, or admin
 * after them): final, so the day is never approved and gives no points. A note, and up to five photos
 * (storage keys under `records/<rejecter>/`).
 */
export const recordRejections = pgTable(
  'record_rejections',
  {
    recordId: text('record_id').primaryKey().references(() => records.id, { onDelete: 'cascade' }),
    level: text('level').notNull(),
    rejectedBy: text('rejected_by').notNull().references(() => users.id),
    rejectedAt: timestamp('rejected_at', { withTimezone: true }).notNull().defaultNow(),
    note: text('note').notNull(),
    photos: jsonb('photos').$type<Array<{ key: string; name: string; contentType: string }>>().notNull().default([]),
  },
  (table) => [check('record_rejections_level_check', sql`${table.level} in ('cluster', 'admin')`)],
);

/** The day's items as they were when it started; `item_id` points at the original row. */
export const recordItems = pgTable(
  'record_items',
  {
    recordId: text('record_id').notNull().references(() => records.id, { onDelete: 'cascade' }),
    itemId: text('item_id').notNull(),
    listId: text('list_id').notNull(),
    listName: text('list_name').notNull(),
    listSort: integer('list_sort').notNull(),
    text: text('text').notNull(),
    sort: integer('sort').notNull(),
    checked: boolean('checked').notNull().default(false),
    /** The item's points when the day started; null: none. */
    points: integer('points'),
  },
  (table) => [primaryKey({ columns: [table.recordId, table.itemId] })],
);

/**
 * Weekdays off, dated (2026-12-04): each row is the set of weekdays (0 Sunday … 6, "0,6") in force from
 * `from_date` until the next row. A day is judged by the row in force on it, so a change never rewrites
 * past days. Admin's changes start tomorrow.
 */
export const checklistDaysOff = pgTable('checklist_days_off', {
  fromDate: date('from_date').primaryKey(),
  days: text('days').notNull().default(''),
});
