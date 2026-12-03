import { bigint, index, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * Who did what in Settings (BR-41). Names and roles are copied in and there are no foreign
 * keys, so an entry never changes and outlives what it is about.
 */
export const settingsLog = pgTable(
  'settings_log',
  {
    id: bigint('id', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    action: text('action').notNull(),
    actorId: text('actor_id').notNull(),
    actorName: text('actor_name').notNull(),
    actorRole: text('actor_role').notNull(),
    /** The actor's salon at the time (salon managers and staff). */
    actorSalonId: text('actor_salon_id'),
    subjectType: text('subject_type'),
    subjectId: text('subject_id'),
    subjectName: text('subject_name'),
    subjectRole: text('subject_role'),
    /** The salon at the time of a person edited, activated or deactivated (salon managers and staff). */
    subjectSalonId: text('subject_salon_id'),
    /** The salon the subject left and the one they joined. */
    fromSalonId: text('from_salon_id'),
    fromSalonName: text('from_salon_name'),
    toSalonId: text('to_salon_id'),
    toSalonName: text('to_salon_name'),
    /** Changed fields: [{ field, from?, to? }]. Never a password, email or phone value. */
    details: jsonb('details'),
  },
  (table) => [
    index('settings_log_actor_id_idx').on(table.actorId),
    index('settings_log_actor_salon_id_idx').on(table.actorSalonId),
    index('settings_log_from_salon_id_idx').on(table.fromSalonId),
    index('settings_log_to_salon_id_idx').on(table.toSalonId),
    index('settings_log_subject_salon_id_idx').on(table.subjectSalonId),
    index('settings_log_subject_id_idx').on(table.subjectId),
  ],
);
