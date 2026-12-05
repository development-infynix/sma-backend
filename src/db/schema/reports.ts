import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { salons, users } from './organization.js';

/**
 * Daily work reports (reports-plan.md §2.5): one per person per India day, a list of works and at
 * most one attachment (a link or an uploaded file). Admin files none.
 */
export const reports = pgTable(
  'reports',
  {
    id: text('id').primaryKey(),
    reportDate: date('report_date').notNull(),
    /** The works, as a JSON array of strings (the UI calls them "works"). */
    reports: jsonb('reports').notNull().default(sql`'[]'::jsonb`),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** The salon it was filed for, kept as it was then (history does not follow a person who moves). */
    salonId: text('salon_id').references(() => salons.id, { onDelete: 'set null' }),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    /** Stamped when the works or the attachment change. */
    editedAt: timestamp('edited_at', { withTimezone: true }),
    attachmentType: text('attachment_type'),
    attachmentUrl: text('attachment_url'),
    attachmentKey: text('attachment_key'),
    attachmentName: text('attachment_name'),
    attachmentSize: integer('attachment_size'),
    attachmentContentType: text('attachment_content_type'),
  },
  (table) => [
    unique('reports_created_by_date_unique').on(table.createdBy, table.reportDate),
    unique('reports_attachment_key_unique').on(table.attachmentKey),
    index('reports_report_date_idx').on(table.reportDate),
    index('reports_created_by_idx').on(table.createdBy),
    check('reports_works_array_check', sql`jsonb_typeof(${table.reports}) = 'array'`),
    check('reports_attachment_type_check', sql`${table.attachmentType} is null or ${table.attachmentType} in ('url', 'file')`),
    // Nothing, a link, or a complete file: never a mix.
    check(
      'reports_attachment_shape_check',
      sql`(${table.attachmentType} is null and ${table.attachmentUrl} is null and ${table.attachmentKey} is null
            and ${table.attachmentName} is null and ${table.attachmentSize} is null and ${table.attachmentContentType} is null)
       or (${table.attachmentType} = 'url' and ${table.attachmentUrl} is not null and ${table.attachmentKey} is null
            and ${table.attachmentName} is null and ${table.attachmentSize} is null and ${table.attachmentContentType} is null)
       or (${table.attachmentType} = 'file' and ${table.attachmentUrl} is null and ${table.attachmentKey} is not null
            and ${table.attachmentName} is not null and ${table.attachmentSize} is not null and ${table.attachmentContentType} is not null)`,
    ),
  ],
);

/**
 * A report's approval chain, copied at filing (one row per tier, in order), so changing the chain in
 * the settings affects new reports only. A tier with nobody allocated is written `skipped`.
 */
export const reportSteps = pgTable(
  'report_steps',
  {
    reportId: text('report_id').notNull().references(() => reports.id, { onDelete: 'cascade' }),
    level: text('level').notNull(),
    position: smallint('position').notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedBy: text('approved_by').references(() => users.id, { onDelete: 'set null' }),
    skipped: boolean('skipped').notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.reportId, table.level] }),
    unique('report_steps_position_unique').on(table.reportId, table.position),
    check('report_steps_level_check', sql`${table.level} in ('manager', 'cluster', 'admin')`),
  ],
);
