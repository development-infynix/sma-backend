import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { Pool, PoolClient } from 'pg';
import { ErrorCodes } from '../common/codes.js';
import { assertSalonAccess } from '../common/scope.js';
import type { CreateUserDto } from './create-user.dto.js';
import type { UpdateUserDto } from './update-user.dto.js';
import type { Actor, Role } from '../auth/actor.js';
import { PG_POOL } from '../db/tokens.js';
import { PointsSweeper } from '../points/points.sweeper.js';
import { changedFields, SettingsLogService, type LogSalon } from '../settings-log/settings-log.service.js';

export type UserRow = {
  id: string;
  name: string;
  role: Role;
  username: string;
  email: string | null;
  phone: string | null;
  active: boolean;
  /** Salons they manage (manager), supervise (cluster) or work at (staff). Empty for admin and unallocated users. */
  salons: Array<{ id: string; name: string }>;
};

type Target = {
  name: string;
  role: Role;
  username: string;
  email: string | null;
  phone: string | null;
  active: boolean;
  salon_id: string | null;
};

/**
 * One user with their salons, in the shape `GET /users` returns. Shared by the list
 * and by the single-row read after an edit, so both always agree.
 */
const USER_ROW_SELECT = `
  select u.id, u.name, u.role, u.username, u.email, u.phone, u.active,
         coalesce(
           json_agg(json_build_object('id', s.id, 'name', s.name) order by s.name)
             filter (where s.id is not null),
           '[]'::json
         ) as salons
  from users u
  left join salons s
    on s.archived = false
   and ((u.role = 'manager' and s.manager_id = u.id)
     or (u.role = 'cluster' and s.cluster_id = u.id)
     or (u.role = 'staff' and s.id = u.salon_id))
`;

@Injectable()
export class UsersService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly log: SettingsLogService,
    private readonly points: PointsSweeper,
  ) {}

  /**
   * scope.md §6.2 GET /users: admin sees everyone; a cluster manager sees the
   * managers and staff of their own salons; a salon manager their own staff (BR-39). Never returns password hashes. One statement.
   */
  async list(actor: Actor): Promise<UserRow[]> {
    const result = await this.pool.query<UserRow>(
      `${USER_ROW_SELECT}
       where $1 = 'admin'
          or ($1 = 'cluster' and u.role = 'manager' and exists (
                select 1 from salons c
                where c.manager_id = u.id and c.cluster_id = $2 and c.archived = false))
          or (u.role = 'staff' and exists (
                select 1 from salons c
                where c.id = u.salon_id and c.archived = false
                  and (($1 = 'cluster' and c.cluster_id = $2)
                    or ($1 = 'manager' and c.manager_id = $2))))
       group by u.id
       order by case u.role when 'admin' then 0 when 'hr' then 1 when 'cluster' then 2 when 'manager' then 3 else 4 end, u.name`,
      [actor.role, actor.id],
    );
    return result.rows;
  }

  /**
   * scope.md §6.2 POST /users. Admin creates managers and staff; a cluster or salon
   * manager only staff for their own salons (BR-39). Usernames
   * and emails are unique; a clash is 409 CONFLICT with `details.field` naming the
   * field, so the form can show the error in place. Only a bcrypt hash is stored.
   */
  async create(actor: Actor, input: CreateUserDto): Promise<UserRow> {
    if (actor.role !== 'admin' && input.role !== 'staff') throw this.staffOnly();
    if (input.salonId && input.role !== 'staff') throw this.salonForStaffOnly();
    const salonId = input.role === 'staff' ? this.newStaffSalon(actor, input.salonId) : null;

    const clash = await this.pool.query<{ field: 'username' | 'email' }>(
      `select case when username = $1 then 'username' else 'email' end as field
       from users
       where username = $1 or ($2::text is not null and email = $2)
       limit 1`,
      [input.username, input.email ?? null],
    );
    if (clash.rows[0]) throw this.taken(clash.rows[0].field);

    const id = randomUUID();
    const passwordHash = await bcrypt.hash(input.password, 10);
    const client = await this.pool.connect();
    let salon: { id: string; name: string } | null = null;
    try {
      await client.query('begin');
      if (salonId) salon = await this.lockSalon(client, salonId);
      await client.query(
        `insert into users (id, name, role, username, email, password_hash, phone, salon_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, input.name, input.role, input.username, input.email ?? null, passwordHash, input.phone ?? null, salonId],
      );
      await this.log.record(client, actor, {
        action: 'user_created',
        user: { id, name: input.name, role: input.role },
        to: salon,
      });
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      // Two people creating the same username at once: the unique index decides.
      const pgError = error as { code?: string; constraint?: string };
      if (pgError.code === '23505') {
        throw this.taken(pgError.constraint?.includes('email') ? 'email' : 'username');
      }
      throw error;
    } finally {
      client.release();
    }

    return {
      id,
      name: input.name,
      role: input.role,
      username: input.username,
      email: input.email ?? null,
      phone: input.phone ?? null,
      active: true,
      salons: salon ? [salon] : [],
    };
  }

  /**
   * scope.md §6.2 PATCH /users/:id. Admin; managers for staff in their salons (BR-39),
   * who may not change a role. Only a cluster manager or admin may move staff.
   * Only the fields present in the body change; a blank email or phone clears it.
   * Role rules: there is exactly one admin account, so the admin keeps that role and
   * nobody else can be given it. Changing someone away from `manager`/`cluster`
   * frees the salons allocated to them (BR-03), because the allocation lives on
   * `salons.manager_id` / `salons.cluster_id`.
   */
  async update(actor: Actor, id: string, input: UpdateUserDto): Promise<UserRow> {
    // The row is locked first, so two edits at once apply one after the other.
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const before = await this.lockTarget(client, actor, id);

      const role = input.role ?? before.role;
      if (actor.role !== 'admin' && role !== before.role) throw this.staffOnly();
      if ((before.role === 'admin') !== (role === 'admin')) throw this.oneAdmin();
      if (input.salonId && role !== 'staff') throw this.salonForStaffOnly();
      const salonId =
        role !== 'staff' ? null : input.salonId === undefined ? before.salon_id : input.salonId;
      let toSalon: LogSalon | null = null;
      if (salonId !== before.salon_id && role === 'staff') {
        this.assertMayMove(actor, salonId);
        // BR-03: a deactivated person keeps what they have but gets nothing new.
        if (salonId && !before.active) {
          throw this.invalid('Activate this account before changing its salon.');
        }
        if (salonId) toSalon = await this.lockSalon(client, salonId);
      }

      const name = input.name ?? before.name;
      const username = input.username ?? before.username;
      const email = input.email === undefined ? before.email : input.email || null;
      const phone = input.phone === undefined ? before.phone : input.phone || null;

      if (username !== before.username || email !== before.email) {
        const clash = await client.query<{ field: 'username' | 'email' }>(
          `select case when username = $1 then 'username' else 'email' end as field
           from users
           where id <> $3 and (username = $1 or ($2::text is not null and email = $2))
           limit 1`,
          [username, email, id],
        );
        if (clash.rows[0]) throw this.taken(clash.rows[0].field);
      }

      await client.query(
        `update users set name = $2, role = $3, username = $4, email = $5, phone = $6, salon_id = $7
         where id = $1`,
        [id, name, role, username, email, phone, salonId],
      );
      const changes = changedFields(
        { name: before.name, role: before.role, username: before.username, email: before.email, phone: before.phone },
        { name, role, username, email, phone },
        ['email', 'phone'],
      );
      if (changes.length > 0) {
        // With the role and salon held until now, so the managers they had see the edit.
        await this.log.record(client, actor, {
          action: 'user_edited',
          user: { id, name, role: before.role },
          userSalonId: await this.salonOf(client, id, before),
          changes,
        });
      }
      // Joining, leaving and moving are their own entries, so each salon's managers see them.
      if (salonId !== before.salon_id) {
        const from = before.salon_id
          ? (await client.query<LogSalon>('select id, name from salons where id = $1', [before.salon_id])).rows[0]
          : null;
        await this.log.record(client, actor, {
          action: 'salon_assigned',
          user: { id, name, role: 'staff' },
          from,
          to: toSalon,
        });
      }
      if (role !== before.role) {
        const freed: Array<LogSalon & { was: Role }> = [];
        if (role !== 'manager') {
          const salons = await client.query<LogSalon>(
            'update salons set manager_id = null where manager_id = $1 returning id, name',
            [id],
          );
          freed.push(...salons.rows.map((salon) => ({ ...salon, was: 'manager' as const })));
        }
        if (role !== 'cluster') {
          const salons = await client.query<LogSalon>(
            'update salons set cluster_id = null where cluster_id = $1 returning id, name',
            [id],
          );
          freed.push(...salons.rows.map((salon) => ({ ...salon, was: 'cluster' as const })));
        }
        for (const { was, ...from } of freed) {
          await this.log.record(client, actor, { action: 'salon_assigned', user: { id, name, role: was }, from });
        }
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      const pgError = error as { code?: string; constraint?: string };
      if (pgError.code === '23505') {
        throw this.taken(pgError.constraint?.includes('email') ? 'email' : 'username');
      }
      throw error;
    } finally {
      client.release();
    }
    this.points.requestSweep();

    const updated = await this.pool.query<UserRow>(
      `${USER_ROW_SELECT} where u.id = $1 group by u.id`,
      [id],
    );
    return updated.rows[0]!;
  }

  /**
   * scope.md §6.2 PATCH /users/:id/active. Admin; managers for staff in their salons (BR-39).
   * Disabling (BR-03) only blocks sign-in: login checks `active`, and every open session
   * is deleted so they are signed out at once. Everything assigned to them stays, so
   * enabling restores it all. The one admin cannot be disabled, or nobody could manage
   * the app.
   */
  async setActive(actor: Actor, id: string, active: boolean): Promise<UserRow> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const before = await this.lockTarget(client, actor, id);
      if (before.role === 'admin' && !active) {
        throw this.invalid('The admin account cannot be deactivated.');
      }
      await client.query('update users set active = $2 where id = $1', [id, active]);
      if (!active) await client.query('delete from sessions where user_id = $1', [id]);
      if (active !== before.active) {
        await this.log.record(client, actor, {
          action: active ? 'user_activated' : 'user_deactivated',
          user: { id, name: before.name, role: before.role },
          userSalonId: await this.salonOf(client, id, before),
        });
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    this.points.requestSweep();

    const updated = await this.pool.query<UserRow>(
      `${USER_ROW_SELECT} where u.id = $1 group by u.id`,
      [id],
    );
    return updated.rows[0]!;
  }

  /**
   * scope.md §6.2 PATCH /users/:id/password. Admin; managers for staff in their salons (BR-39).
   * The password must pass the policy (the DTO checks it); only a bcrypt hash is stored.
   * Every session the user has is deleted so the old password's sign-ins end at once,
   * except `keepSessionId`: the admin's own current session when they change their own
   * password. Works for disabled accounts too (they still cannot sign in until enabled).
   */
  async setPassword(
    actor: Actor,
    id: string,
    password: string,
    keepSessionId: string,
  ): Promise<{ id: string }> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const target = await this.lockTarget(client, actor, id);
      // Your own password only through Change password, which asks for the current one (gap 15).
      if (id === actor.id) {
        throw this.invalid('Change your own password with Change password; it asks for your current one.');
      }
      await client.query('update users set password_hash = $2 where id = $1', [
        id,
        await bcrypt.hash(password, 10),
      ]);
      await client.query('delete from sessions where user_id = $1 and id <> $2', [id, keepSessionId]);
      await this.log.record(client, actor, {
        action: 'password_changed',
        user: { id, name: target.name, role: target.role },
      });
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    return { id };
  }

  /**
   * Locks the person being changed and checks the caller may change them (BR-39): admin
   * anyone; a cluster or salon manager only staff whose salon is in their scope.
   */
  private async lockTarget(client: PoolClient, actor: Actor, id: string): Promise<Target> {
    const result = await client.query<Target>(
      `select name, role, username, email, phone, active, salon_id
       from users where id = $1 for update`,
      [id],
    );
    const target = result.rows[0];
    if (!target) throw this.notFound();
    if (actor.role !== 'admin') {
      if (target.role !== 'staff') throw this.staffOnly();
      assertSalonAccess(actor, target.salon_id ?? '');
    }
    return target;
  }

  /** Where a new staff member goes: a salon manager's own, or one chosen in scope. */
  private newStaffSalon(actor: Actor, requested: string | undefined): string | null {
    if (actor.role === 'admin') return requested ?? null;
    const salonId = requested ?? (actor.role === 'manager' ? actor.salonIds[0] : undefined);
    if (!salonId) {
      throw this.invalid(
        actor.role === 'manager' ? 'You are not allocated to a salon yet.' : 'Choose a salon.',
      );
    }
    assertSalonAccess(actor, salonId);
    return salonId;
  }

  private assertMayMove(actor: Actor, salonId: string | null): void {
    if (actor.role === 'admin') return;
    if (actor.role !== 'cluster') throw this.forbidden('Only a cluster manager or admin can move staff.');
    if (!salonId) throw this.invalid('Choose a salon.');
    assertSalonAccess(actor, salonId);
  }

  /** The salon a person works in or manages, kept with log entries about them (BR-41). */
  private async salonOf(client: PoolClient, id: string, user: Target): Promise<string | null> {
    if (user.role !== 'manager') return user.salon_id;
    const runs = await client.query<{ id: string }>(
      'select id from salons where manager_id = $1 and archived = false',
      [id],
    );
    return runs.rows[0]?.id ?? null;
  }

  /** Held until commit, so the salon cannot be archived while someone is put in it. */
  private async lockSalon(client: PoolClient, id: string): Promise<{ id: string; name: string }> {
    const result = await client.query<{ id: string; name: string }>(
      'select id, name from salons where id = $1 and archived = false for share',
      [id],
    );
    const salon = result.rows[0];
    if (!salon) throw this.invalid('That salon does not exist.');
    return salon;
  }

  private invalid(message: string): HttpException {
    return new HttpException(
      { code: ErrorCodes.VALIDATION, message, details: { message: [message] } },
      HttpStatus.BAD_REQUEST,
    );
  }

  private forbidden(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.FORBIDDEN, message }, HttpStatus.FORBIDDEN);
  }

  private staffOnly(): HttpException {
    return this.forbidden('You can only manage staff accounts.');
  }

  private salonForStaffOnly(): HttpException {
    return this.invalid('Only staff are given a salon here. Allocate managers from the salon.');
  }

  private notFound(): HttpException {
    return new HttpException(
      { code: ErrorCodes.NOT_FOUND, message: 'That user no longer exists.' },
      HttpStatus.NOT_FOUND,
    );
  }

  private oneAdmin(): HttpException {
    return new HttpException(
      {
        code: ErrorCodes.VALIDATION,
        message: 'There is only one admin account.',
        details: { message: ['There is only one admin account.'], field: 'role' },
      },
      HttpStatus.BAD_REQUEST,
    );
  }

  private taken(field: 'username' | 'email'): HttpException {
    return new HttpException(
      {
        code: ErrorCodes.CONFLICT,
        message: field === 'username' ? 'That username is taken.' : 'That email is already in use.',
        details: { field },
      },
      HttpStatus.CONFLICT,
    );
  }
}
