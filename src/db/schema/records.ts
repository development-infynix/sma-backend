import { boolean, check, date, index, integer, pgTable, primaryKey, text, timestamp, unique } from 'drizzle-orm/pg-core';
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
  },
  (table) => [primaryKey({ columns: [table.recordId, table.itemId] })],
);
