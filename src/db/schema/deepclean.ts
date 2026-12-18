import { boolean, check, date, index, integer, pgTable, primaryKey, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { salons, users } from './organization.js';

/**
 * One deep clean of one salon (deep-clean.md), created by admin or the cluster manager for a date.
 * What to tick is its own (`deep_clean_items`), written by whoever creates it.
 */
export const deepCleans = pgTable(
  'deep_cleans',
  {
    id: text('id').primaryKey(),
    salonId: text('salon_id').notNull().references(() => salons.id),
    date: date('date').notNull(),
    /** Its own points; null: the default in Rewards, Applications. */
    points: integer('points'),
    createdBy: text('created_by').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    notes: text('notes').notNull().default(''),
    /** Sent for approval; cleared again by a redo. */
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completedBy: text('completed_by').references(() => users.id),
    redoNote: text('redo_note'),
    redoBy: text('redo_by').references(() => users.id),
    redoAt: timestamp('redo_at', { withTimezone: true }),
  },
  (table) => [
    unique('deep_cleans_salon_date_unique').on(table.salonId, table.date),
    index('deep_cleans_date_idx').on(table.date),
    check('deep_cleans_points_check', sql`${table.points} is null or ${table.points} > 0`),
    check('deep_cleans_completed_check', sql`(${table.completedAt} is null) = (${table.completedBy} is null)`),
  ],
);

export const deepCleanItems = pgTable(
  'deep_clean_items',
  {
    deepCleanId: text('deep_clean_id').notNull().references(() => deepCleans.id, { onDelete: 'cascade' }),
    itemId: text('item_id').notNull(),
    text: text('text').notNull(),
    sort: integer('sort').notNull(),
    checked: boolean('checked').notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.deepCleanId, table.itemId] })],
);

/** Photos in pairs: a before and an after one for each `pair`, as many pairs as needed. `key`: on the files disk. */
export const deepCleanPhotos = pgTable(
  'deep_clean_photos',
  {
    deepCleanId: text('deep_clean_id').notNull().references(() => deepCleans.id, { onDelete: 'cascade' }),
    pair: integer('pair').notNull(),
    side: text('side').notNull(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.deepCleanId, table.pair, table.side] }),
    check('deep_clean_photos_side_check', sql`${table.side} in ('before', 'after')`),
  ],
);

/** The cluster manager's approval, then admin's, as a salon day's (`record_approvals`). A redo removes them. */
export const deepCleanApprovals = pgTable(
  'deep_clean_approvals',
  {
    deepCleanId: text('deep_clean_id').notNull().references(() => deepCleans.id, { onDelete: 'cascade' }),
    level: text('level').notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
    approvedBy: text('approved_by').notNull().references(() => users.id),
    /** The last approval it needed: it is done, and its points are given. */
    final: boolean('final').notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.deepCleanId, table.level] }),
    check('deep_clean_approvals_level_check', sql`${table.level} in ('cluster', 'admin')`),
  ],
);
