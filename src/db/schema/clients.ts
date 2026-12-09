import { sql } from 'drizzle-orm';
import { bigserial, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { salons, users } from './organization.js';

/** One spreadsheet import (clients-module.md §2.4): its counts, filled in batch by batch. */
export const clientImports = pgTable(
  'client_imports',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    fileName: text('file_name').notNull(),
    status: text('status').notNull().default('processing'),
    /** Data rows in the file (headings excluded). */
    rowCount: integer('row_count').notNull(),
    addedCount: integer('added_count').notNull().default(0),
    duplicateCount: integer('duplicate_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('client_imports_created_at_idx').on(table.createdAt),
    check('client_imports_name_check', sql`length(trim(${table.name})) between 1 and 120`),
    check('client_imports_file_name_check', sql`length(trim(${table.fileName})) between 1 and 255`),
    check('client_imports_status_check', sql`${table.status} in ('processing', 'completed', 'failed')`),
    check('client_imports_row_count_check', sql`${table.rowCount} between 0 and 500`),
  ],
);

/**
 * The chain's client directory (clients-module.md): one record per person across every salon (D1),
 * the source of truth Sales will point at. Email is stored lowercased, phone as digits only (§2.2),
 * and each is unique when given (D2).
 */
export const clients = pgTable(
  'clients',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email'),
    phone: text('phone'),
    customFields: jsonb('custom_fields').$type<Record<string, string>>().notNull().default({}),
    source: text('source').notNull(),
    importId: text('import_id').references(() => clientImports.id, { onDelete: 'set null' }),
    /** The salon of the person who added them; null for admin, cluster managers and imports. */
    salonId: text('salon_id').references(() => salons.id, { onDelete: 'set null' }),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('clients_email_key').on(table.email).where(sql`${table.email} is not null`),
    uniqueIndex('clients_phone_key').on(table.phone).where(sql`${table.phone} is not null`),
    index('clients_created_at_idx').on(table.createdAt.desc(), table.id.desc()),
    index('clients_import_id_idx').on(table.importId),
    check('clients_name_check', sql`length(trim(${table.name})) between 1 and 200`),
    check('clients_email_check', sql`${table.email} is null or (${table.email} = lower(trim(${table.email})) and length(${table.email}) between 3 and 320)`),
    check('clients_phone_check', sql`${table.phone} is null or ${table.phone} ~ '^[0-9]{7,15}$'`),
    check('clients_contact_check', sql`${table.email} is not null or ${table.phone} is not null`),
    check('clients_custom_fields_check', sql`jsonb_typeof(${table.customFields}) = 'object'`),
    check('clients_source_check', sql`${table.source} in ('manual', 'imported')`),
  ],
);

/** A client's History tab (§2.3): one row per event, written in the same statement as the change. */
export const clientActivityLog = pgTable(
  'client_activity_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('client_activity_log_client_idx').on(table.clientId, table.id.desc()),
    check('client_activity_log_action_check', sql`${table.action} in ('created', 'updated')`),
  ],
);
