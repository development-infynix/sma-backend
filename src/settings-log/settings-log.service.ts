import { Inject, Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { Actor, Role } from '../auth/actor.js';
import { PG_POOL } from '../db/tokens.js';

export type LogAction =
  | 'signed_in'
  | 'signed_out'
  | 'user_created'
  | 'user_edited'
  | 'user_activated'
  | 'user_deactivated'
  | 'password_changed'
  | 'salon_created'
  | 'salon_edited'
  | 'salon_deleted'
  /** Someone joined, left or moved between salons: staff, manager or cluster manager. */
  | 'salon_assigned'
  | 'permissions_changed'
  | 'contest_settings_changed';

export type LogSalon = { id: string; name: string };
/** A changed field; `from` and `to` are left out for values the log should not keep. */
export type LogChange = { field: string; from?: string | null; to?: string | null };

type Entry = {
  action: LogAction;
  user?: { id: string; name: string; role: Role };
  salon?: LogSalon;
  /** The role whose menus changed (BR-42). */
  role?: Role;
  /** The user's salon at the time, whose managers may see the entry. */
  userSalonId?: string | null;
  from?: LogSalon | null;
  to?: LogSalon | null;
  changes?: LogChange[];
};

export type LogRow = {
  id: string;
  at: Date;
  action: LogAction;
  actorName: string;
  actorRole: Role;
  subjectName: string | null;
  subjectRole: Role | null;
  fromSalon: string | null;
  toSalon: string | null;
  changes: LogChange[];
  /** The viewer did it / it was done to the viewer. */
  byMe: boolean;
  aboutMe: boolean;
};

/** Fields whose values differ, in order. Those in `hidden` are named but their values not kept. */
export function changedFields<T extends object>(
  before: T,
  after: T,
  hidden: Array<keyof T> = [],
): LogChange[] {
  return (Object.keys(after) as Array<keyof T & string>)
    .filter((field) => before[field] !== after[field])
    .map((field) =>
      hidden.includes(field)
        ? { field }
        : { field, from: before[field] as string | null, to: after[field] as string | null },
    );
}

/** The salon an actor's own entries belong to; admin and cluster managers have none. */
export function actorSalon(actor: Actor): string | null {
  return actor.role === 'manager' || actor.role === 'staff' ? (actor.salonIds[0] ?? null) : null;
}

/** BR-41: the Settings activity log. */
@Injectable()
export class SettingsLogService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** Written in the caller's transaction, so an entry exists exactly when the change does. */
  async record(client: PoolClient, actor: Actor, entry: Entry): Promise<void> {
    const subject = entry.user ?? entry.salon ?? (entry.role && { id: entry.role, name: entry.role });
    await client.query(
      `insert into settings_log
         (action, actor_id, actor_name, actor_role, actor_salon_id,
          subject_type, subject_id, subject_name, subject_role,
          from_salon_id, from_salon_name, to_salon_id, to_salon_name, details, subject_salon_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        entry.action,
        actor.id,
        actor.name,
        actor.role,
        actorSalon(actor),
        entry.user ? 'user' : entry.salon ? 'salon' : entry.role ? 'role' : null,
        subject?.id ?? null,
        subject?.name ?? null,
        entry.user?.role ?? null,
        entry.from?.id ?? null,
        entry.from?.name ?? null,
        entry.to?.id ?? null,
        entry.to?.name ?? null,
        entry.changes?.length ? JSON.stringify(entry.changes) : null,
        entry.userSalonId ?? null,
      ],
    );
  }

  /**
   * Newest first. Admin sees everything. Everyone sees what they did, and their own account
   * being created, edited, moved, activated or deactivated and its password changed. A cluster manager also sees what managers and staff did while in one of the
   * salons they supervise now, those people being edited, activated or deactivated, and their joining or leaving; a salon manager the
   * same for staff. Salons are matched as they were at the time, so a person who moves leaves
   * their entries behind, and a replacement manager sees the salon's earlier ones.
   */
  async list(
    actor: Actor,
    before: string | undefined,
    limit: number,
  ): Promise<{ items: LogRow[]; nextBefore: string | null }> {
    const roles: Role[] =
      actor.role === 'cluster' ? ['manager', 'staff'] : actor.role === 'manager' ? ['staff'] : [];
    const result = await this.pool.query<LogRow>(
      `select id::text as id, at, action,
              actor_name as "actorName", actor_role as "actorRole",
              subject_name as "subjectName", subject_role as "subjectRole",
              from_salon_name as "fromSalon", to_salon_name as "toSalon",
              coalesce(details, '[]'::jsonb) as changes,
              actor_id = $2 as "byMe",
              (subject_type = 'user' and subject_id = $2) is true as "aboutMe"
       from settings_log
       where ($5::bigint is null or id < $5)
         and ($1 = 'admin'
           or actor_id = $2
           or (subject_id = $2
               and action in ('password_changed', 'user_edited', 'user_activated', 'user_deactivated',
                              'user_created', 'salon_assigned'))
           or (action in ('user_edited', 'user_activated', 'user_deactivated')
               and subject_role = any($4::text[])
               and subject_salon_id = any($3::text[]))
           or (actor_role = any($4::text[]) and actor_salon_id = any($3::text[]))
           or (subject_role = any($4::text[])
               and (from_salon_id = any($3::text[]) or to_salon_id = any($3::text[]))))
       order by settings_log.id desc
       limit $6`,
      [actor.role, actor.id, actor.salonIds, roles, before ?? null, limit + 1],
    );
    const items = result.rows.slice(0, limit);
    return { items, nextBefore: result.rows.length > limit ? items[items.length - 1]!.id : null };
  }
}
