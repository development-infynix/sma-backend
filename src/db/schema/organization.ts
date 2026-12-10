import {
  boolean,
  pgTable,
  text,
  uniqueIndex,
  index,
  check,
  timestamp,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    role: text('role').notNull(),
    username: text('username').notNull().unique(),
    email: text('email').unique(),
    passwordHash: text('password_hash').notNull(),
    phone: text('phone'),
    /** The salon a staff member works at (BR-39); null for every other role. */
    salonId: text('salon_id').references((): AnyPgColumn => salons.id),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('users_role_check', sql`${table.role} in ('admin', 'cluster', 'manager', 'staff', 'hr')`),
    check('users_salon_staff_check', sql`${table.role} = 'staff' or ${table.salonId} is null`),
    index('users_salon_id_idx').on(table.salonId),
  ],
);

export const salons = pgTable(
  'salons',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    location: text('location').notNull(),
    code: text('code').notNull(),
    managerId: text('manager_id').references(() => users.id),
    clusterId: text('cluster_id').references(() => users.id),
    /** Opening hours as HH:MM, India time; null until set. Closing is the same day. */
    openTime: text('open_time'),
    closeTime: text('close_time'),
    archived: boolean('archived').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // A deleted (archived) salon's code can be used again.
    uniqueIndex('salons_code_unique').on(table.code).where(sql`${table.archived} = false`),
    uniqueIndex('salons_manager_id_unique')
      .on(table.managerId)
      .where(sql`${table.managerId} is not null`),
    index('salons_cluster_id_idx').on(table.clusterId),
    check('salons_open_time_check', sql`${table.openTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    check('salons_close_time_check', sql`${table.closeTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    check('salons_hours_check', sql`${table.closeTime} > ${table.openTime}`),
  ],
);

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});
