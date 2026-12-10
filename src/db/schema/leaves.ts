import { sql } from 'drizzle-orm';
import { bigserial, boolean, check, date, index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { salons, users } from './organization.js';

/** The leave types (leave-module.md L7), stored as keys; the app shows their labels. */
export const LEAVE_TYPES = ['casual', 'sick', 'earned', 'emergency', 'comp_off', 'unpaid', 'parental'] as const;

/** A leave application (leave-module.md §2.3). Never edited: cancelled and applied again (L15). */
export const leaves = pgTable(
  'leaves',
  {
    id: text('id').primaryKey(),
    personId: text('person_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
    appliedBy: text('applied_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
    /** The person's salon when they applied; null for a cluster manager. */
    salonId: text('salon_id').references(() => salons.id, { onDelete: 'set null' }),
    type: text('type').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    half: text('half').notNull().default('full'),
    reason: text('reason').notNull(),
    attachmentKey: text('attachment_key').unique(),
    attachmentName: text('attachment_name'),
    attachmentSize: integer('attachment_size'),
    attachmentContentType: text('attachment_content_type'),
    status: text('status').notNull().default('pending'),
    decidedBy: text('decided_by').references(() => users.id, { onDelete: 'set null' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note'),
    /** The HR step, when admin approves after HR (leave_settings.admin_approval). */
    hrDecidedBy: text('hr_decided_by').references(() => users.id, { onDelete: 'set null' }),
    hrDecidedAt: timestamp('hr_decided_at', { withTimezone: true }),
    hrNote: text('hr_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('leaves_person_from_idx').on(table.personId, table.fromDate),
    index('leaves_salon_from_idx').on(table.salonId, table.fromDate),
    index('leaves_status_from_idx').on(table.status, table.fromDate),
    check('leaves_type_check', sql`${table.type} in ('casual', 'sick', 'earned', 'emergency', 'comp_off', 'unpaid', 'parental')`),
    check('leaves_half_check', sql`${table.half} in ('full', 'first', 'second')`),
    check('leaves_status_check', sql`${table.status} in ('pending', 'hr_approved', 'approved', 'rejected', 'cancelled')`),
    check('leaves_range_check', sql`${table.toDate} >= ${table.fromDate} and ${table.toDate} - ${table.fromDate} < 60`),
    check('leaves_half_day_check', sql`${table.half} = 'full' or ${table.fromDate} = ${table.toDate}`),
    check('leaves_decided_check', sql`(${table.status} in ('pending', 'hr_approved')) = (${table.decidedAt} is null)`),
    check('leaves_reason_check', sql`char_length(${table.reason}) between 1 and 1000`),
    check('leaves_note_check', sql`${table.decisionNote} is null or char_length(${table.decisionNote}) <= 1000`),
    check('leaves_hr_note_check', sql`${table.hrNote} is null or char_length(${table.hrNote}) <= 1000`),
  ],
);

/** A leave's history (L19): one row per change, written in the same statement as the change. */
export const leaveActivityLog = pgTable(
  'leave_activity_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    leaveId: text('leave_id').notNull().references(() => leaves.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('leave_activity_log_leave_idx').on(table.leaveId, table.id.desc()),
    check('leave_activity_log_action_check', sql`${table.action} in ('applied', 'attached', 'hr_approved', 'approved', 'rejected', 'cancelled')`),
  ],
);

/** One written policy, shown to everyone on the Leaves policies drawer. */
export type LeavePolicy = { title: string; text: string };

/**
 * The leave policies, one row (admin edits them): the prior notice in days (sick and emergency
 * leave are exempt), whether sick leave needs a medical report before approval, the leave types
 * people may apply for, and the written policies.
 */
export const leaveSettings = pgTable(
  'leave_settings',
  {
    id: boolean('id').primaryKey().default(true),
    noticeDays: integer('notice_days').notNull().default(3),
    sickReportRequired: boolean('sick_report_required').notNull().default(true),
    /** Emergency leave is approved only with proof attached. */
    emergencyProofRequired: boolean('emergency_proof_required').notNull().default(false),
    /** After HR approves, admin approves too; off: HR's approval is final. */
    adminApproval: boolean('admin_approval').notNull().default(true),
    leaveTypes: text('leave_types').array().notNull().default(sql`array['casual','sick','earned','emergency','comp_off','unpaid','parental']::text[]`),
    policies: jsonb('policies').$type<LeavePolicy[]>().notNull().default(sql`'[]'::jsonb`),
    updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('leave_settings_id_check', sql`${table.id}`),
    check('leave_settings_notice_check', sql`${table.noticeDays} between 0 and 60`),
    check(
      'leave_settings_types_check',
      sql`cardinality(${table.leaveTypes}) >= 1 and ${table.leaveTypes} <@ array['casual','sick','earned','emergency','comp_off','unpaid','parental']::text[]`,
    ),
    check('leave_settings_policies_check', sql`jsonb_typeof(${table.policies}) = 'array'`),
  ],
);
