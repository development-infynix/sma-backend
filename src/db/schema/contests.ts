import { boolean, check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { salons, users } from './organization.js';

/** On the files disk; served as short-lived links. */
export type EntryPhoto = { key: string; name: string; contentType: string };

/**
 * A contest (docs/contests.md): a target for one service or product, met by each participant on their own,
 * for points. Who may join follows `kind`: product, the salon managers and staff; service, staff only.
 */
export const contests = pgTable(
  'contests',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    kind: text('kind').notNull(),
    /** What is sold, e.g. "Keratin treatment". */
    item: text('item').notNull(),
    /** For each participant. */
    targetQty: integer('target_qty').notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    /** The last day to join. */
    joinBy: date('join_by').notNull(),
    /** Its own points (0: none); null: the default in Rewards, Applications. */
    points: integer('points'),
    description: text('description').notNull().default(''),
    /** Product contests: what the product looks like, if the host added it. */
    image: jsonb('image').$type<EntryPhoto>(),
    /** False: ended early. Over or not started yet comes from the dates. */
    active: boolean('active').notNull().default(true),
    createdBy: text('created_by').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('contests_active_end_idx').on(table.active, table.endDate),
    check('contests_kind_check', sql`${table.kind} in ('product', 'service')`),
    check('contests_target_check', sql`${table.targetQty} between 1 and 9999`),
    check('contests_dates_check', sql`${table.endDate} >= ${table.startDate}`),
    check('contests_join_check', sql`${table.joinBy} <= ${table.endDate}`),
    check('contests_points_check', sql`${table.points} is null or ${table.points} >= 0`),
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
  },
  (table) => [
    primaryKey({ columns: [table.contestId, table.userId] }),
    index('contest_participants_user_idx').on(table.userId),
    check('contest_participants_removed_check', sql`(${table.removedAt} is null) = (${table.removedBy} is null)`),
  ],
);

/** One submission of a person's own work, checked once by the cluster manager or admin. */
export const contestEntries = pgTable(
  'contest_entries',
  {
    id: text('id').primaryKey(),
    contestId: text('contest_id').notNull().references(() => contests.id, { onDelete: 'cascade' }),
    salonId: text('salon_id').notNull().references(() => salons.id),
    /** Whose work it is. */
    userId: text('user_id').notNull().references(() => users.id),
    date: date('date').notNull(),
    qty: integer('qty').notNull(),
    /** The bill number, or a note. */
    note: text('note').notNull().default(''),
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
    check('contest_entries_qty_check', sql`${table.qty} between 1 and 50`),
    check('contest_entries_status_check', sql`${table.status} in ('pending', 'verified', 'rejected')`),
    check(
      'contest_entries_verified_check',
      sql`(${table.status} = 'pending') = (${table.verifiedBy} is null) and (${table.verifiedBy} is null) = (${table.verifiedAt} is null)`,
    ),
  ],
);
