import { sql } from 'drizzle-orm';
import { bigserial, boolean, check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';
import { clients } from './clients.js';
import { salons, users } from './organization.js';

/** The Sales settings, one row (S17): the day of the month after which a month's targets are read-only. */
export const salesSettings = pgTable(
  'sales_settings',
  {
    id: boolean('id').primaryKey().default(true),
    targetCloseDay: integer('target_close_day').notNull().default(5),
    updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('sales_settings_id_check', sql`${table.id}`),
    check('sales_settings_target_close_day_check', sql`${table.targetCloseDay} between 1 and 28`),
  ],
);

/** Each salon's monthly service and product targets (S2); `0/0` means "No target set" (S7). */
export const salesTargets = pgTable(
  'sales_targets',
  {
    salonId: text('salon_id').notNull().references(() => salons.id, { onDelete: 'restrict' }),
    /** The first day of the month. */
    month: date('month').notNull(),
    service: integer('service').notNull().default(0),
    product: integer('product').notNull().default(0),
    updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.salonId, table.month] }),
    check('sales_targets_month_check', sql`extract(day from ${table.month}) = 1`),
    check('sales_targets_service_check', sql`${table.service} between 0 and 999999999`),
    check('sales_targets_product_check', sql`${table.product} between 0 and 999999999`),
  ],
);

/**
 * A salon's monthly target for one role (S19): `manager` is the salon manager's; `staff` is what each
 * of its staff is to reach. The salon's own target (`sales_targets`) is the manager's plus the staff
 * target times the salon's staff, set by the server whenever these are saved.
 */
export const salesRoleTargets = pgTable(
  'sales_role_targets',
  {
    salonId: text('salon_id').notNull().references(() => salons.id, { onDelete: 'restrict' }),
    /** The first day of the month. */
    month: date('month').notNull(),
    role: text('role').notNull(),
    service: integer('service').notNull().default(0),
    product: integer('product').notNull().default(0),
    updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.salonId, table.month, table.role] }),
    check('sales_role_targets_role_check', sql`${table.role} in ('manager', 'staff')`),
    check('sales_role_targets_month_check', sql`extract(day from ${table.month}) = 1`),
    check('sales_role_targets_service_check', sql`${table.service} between 0 and 999999999`),
    check('sales_role_targets_product_check', sql`${table.product} between 0 and 999999999`),
  ],
);

/** A payment a salon took, against a client (S5); cancelled, never deleted (S12, but S15). */
export const payments = pgTable(
  'payments',
  {
    id: text('id').primaryKey(),
    salonId: text('salon_id').notNull().references(() => salons.id, { onDelete: 'restrict' }),
    clientId: text('client_id').notNull().references(() => clients.id, { onDelete: 'cascade' }),
    paidOn: date('paid_on').notNull(),
    service: integer('service').notNull().default(0),
    product: integer('product').notNull().default(0),
    method: text('method').notNull(),
    note: text('note'),
    status: text('status').notNull().default('paid'),
    cancelReason: text('cancel_reason'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: text('cancelled_by').references(() => users.id, { onDelete: 'set null' }),
    recordedBy: text('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('payments_salon_paid_on_idx').on(table.salonId, table.paidOn.desc()),
    index('payments_client_id_idx').on(table.clientId),
    check('payments_method_check', sql`${table.method} in ('cash', 'upi', 'card')`),
    check('payments_status_check', sql`${table.status} in ('paid', 'cancelled')`),
    check('payments_service_check', sql`${table.service} between 0 and 999999999`),
    check('payments_product_check', sql`${table.product} between 0 and 999999999`),
    check('payments_total_check', sql`${table.service} + ${table.product} > 0`),
    check('payments_cancelled_check', sql`(${table.status} = 'cancelled') = (${table.cancelledAt} is not null)`),
    check('payments_note_check', sql`${table.note} is null or char_length(${table.note}) <= 500`),
    check('payments_cancel_reason_check', sql`${table.cancelReason} is null or char_length(${table.cancelReason}) <= 500`),
  ],
);

/** A payment's History tab (S8): one row per change, written in the same statement as the change. */
export const paymentActivityLog = pgTable(
  'payment_activity_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    paymentId: text('payment_id').notNull().references(() => payments.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('payment_activity_log_payment_idx').on(table.paymentId, table.id.desc()),
    check('payment_activity_log_action_check', sql`${table.action} in ('created', 'updated', 'cancelled')`),
  ],
);
