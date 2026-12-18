import { check, date, index, integer, pgTable, primaryKey, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { salons, users } from './organization.js';

/**
 * The points ledger (points.md): one row per person per award. Every module that gives points
 * (checklists now, contests next) writes here with its own `source`; the points are copied in, so
 * changing a checklist's points later never rewrites an award. Admin never earns points.
 */
export const pointAwards = pgTable(
  'point_awards',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id),
    salonId: text('salon_id').references(() => salons.id),
    /** What gave it: 'checklist' (a salon day's list, once the day is finally approved). */
    source: text('source').notNull(),
    /** The source row (a checklist: the salon day, `records.id`). */
    sourceId: text('source_id').notNull(),
    /** Within the source (a checklist: the list id); '' when the source has one award per person. */
    sourceKey: text('source_key').notNull().default(''),
    /** What people read, e.g. "Opening checklist". */
    label: text('label').notNull(),
    points: integer('points').notNull(),
    /** The day it was earned for (India date): the month it counts in. */
    earnedOn: date('earned_on').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('point_awards_once').on(table.source, table.sourceId, table.sourceKey, table.userId),
    index('point_awards_user_earned_idx').on(table.userId, table.earnedOn),
    check('point_awards_points_check', sql`${table.points} > 0`),
  ],
);

/**
 * The stars points have turned into (points.md): one row per star, with the points it took, so changing
 * how many points make a star never touches the ones already earned.
 */
export const pointStars = pgTable(
  'point_stars',
  {
    userId: text('user_id').notNull().references(() => users.id),
    /** The person's first, second, … */
    number: integer('number').notNull(),
    points: integer('points').notNull(),
    earnedOn: date('earned_on').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.number] }),
    check('point_stars_points_check', sql`${table.points} > 0`),
  ],
);
