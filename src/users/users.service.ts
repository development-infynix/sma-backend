import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { Pool } from 'pg';
import { ErrorCodes } from '../common/codes.js';
import type { CreateUserDto } from './create-user.dto.js';
import type { UpdateUserDto } from './update-user.dto.js';
import type { Actor, Role } from '../auth/actor.js';
import { PG_POOL } from '../db/tokens.js';

export type UserRow = {
  id: string;
  name: string;
  role: Role;
  username: string;
  email: string | null;
  phone: string | null;
  active: boolean;
  /** Salons they manage (manager) or supervise (cluster). Empty for admin and unallocated users. */
  salons: Array<{ id: string; name: string }>;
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
     or (u.role = 'cluster' and s.cluster_id = u.id))
`;

@Injectable()
export class UsersService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /**
   * scope.md §6.2 GET /users: admin sees everyone; a cluster manager sees the
   * salon managers of their own cluster. Never returns password hashes. One statement.
   */
  async list(actor: Actor): Promise<UserRow[]> {
    const result = await this.pool.query<UserRow>(
      `${USER_ROW_SELECT}
       where $1 = 'admin'
          or (u.role = 'manager' and exists (
                select 1 from salons c
                where c.manager_id = u.id and c.cluster_id = $2 and c.archived = false))
       group by u.id
       order by case u.role when 'admin' then 0 when 'cluster' then 1 else 2 end, u.name`,
      [actor.role, actor.id],
    );
    return result.rows;
  }

  /**
   * scope.md §6.2 POST /users (admin only, enforced by the controller). Usernames
   * and emails are unique; a clash is 409 CONFLICT with `details.field` naming the
   * field, so the form can show the error in place. Only a bcrypt hash is stored.
   */
  async create(input: CreateUserDto): Promise<UserRow> {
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
    try {
      await this.pool.query(
        `insert into users (id, name, role, username, email, password_hash, phone)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [id, input.name, input.role, input.username, input.email ?? null, passwordHash, input.phone ?? null],
      );
    } catch (error) {
      // Two admins creating the same username at once: the unique index decides.
      const pgError = error as { code?: string; constraint?: string };
      if (pgError.code === '23505') {
        throw this.taken(pgError.constraint?.includes('email') ? 'email' : 'username');
      }
      throw error;
    }

    return {
      id,
      name: input.name,
      role: input.role,
      username: input.username,
      email: input.email ?? null,
      phone: input.phone ?? null,
      active: true,
      salons: [],
    };
  }

  /**
   * scope.md §6.2 PATCH /users/:id (admin only, enforced by the controller).
   * Only the fields present in the body change; a blank email or phone clears it.
   * Role rules: there is exactly one admin account, so the admin keeps that role and
   * nobody else can be given it. Changing someone away from `manager`/`cluster`
   * frees the salons allocated to them (BR-03), because the allocation lives on
   * `salons.manager_id` / `salons.cluster_id`.
   */
  async update(id: string, input: UpdateUserDto): Promise<UserRow> {
    const current = await this.pool.query<{
      name: string;
      role: Role;
      username: string;
      email: string | null;
      phone: string | null;
    }>('select name, role, username, email, phone from users where id = $1', [id]);
    const before = current.rows[0];
    if (!before) {
      throw new HttpException(
        { code: ErrorCodes.NOT_FOUND, message: 'That user no longer exists.' },
        HttpStatus.NOT_FOUND,
      );
    }

    const role = input.role ?? before.role;
    if ((before.role === 'admin') !== (role === 'admin')) throw this.oneAdmin();

    const name = input.name ?? before.name;
    const username = input.username ?? before.username;
    const email = input.email === undefined ? before.email : input.email || null;
    const phone = input.phone === undefined ? before.phone : input.phone || null;

    if (username !== before.username || email !== before.email) {
      const clash = await this.pool.query<{ field: 'username' | 'email' }>(
        `select case when username = $1 then 'username' else 'email' end as field
         from users
         where id <> $3 and (username = $1 or ($2::text is not null and email = $2))
         limit 1`,
        [username, email, id],
      );
      if (clash.rows[0]) throw this.taken(clash.rows[0].field);
    }

    // One transaction: the user and the salons they are freed from change together.
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(
        `update users set name = $2, role = $3, username = $4, email = $5, phone = $6
         where id = $1`,
        [id, name, role, username, email, phone],
      );
      if (role !== before.role) {
        if (role !== 'manager') {
          await client.query('update salons set manager_id = null where manager_id = $1', [id]);
        }
        if (role !== 'cluster') {
          await client.query('update salons set cluster_id = null where cluster_id = $1', [id]);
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

    const updated = await this.pool.query<UserRow>(
      `${USER_ROW_SELECT} where u.id = $1 group by u.id`,
      [id],
    );
    return updated.rows[0]!;
  }

  /**
   * scope.md §6.2 PATCH /users/:id/active (admin only, enforced by the controller).
   * Disabling (BR-03) does three things in one transaction: the account can no longer
   * sign in (login checks `active`), every open session is deleted so they are signed
   * out at once, and the salons they run or supervise are freed. Enabling only turns
   * sign-in back on; salons are not re-allocated. The one admin cannot be disabled,
   * or nobody could manage the app.
   */
  async setActive(id: string, active: boolean): Promise<UserRow> {
    const current = await this.pool.query<{ role: Role }>('select role from users where id = $1', [id]);
    const before = current.rows[0];
    if (!before) {
      throw new HttpException(
        { code: ErrorCodes.NOT_FOUND, message: 'That user no longer exists.' },
        HttpStatus.NOT_FOUND,
      );
    }
    if (before.role === 'admin' && !active) {
      const message = 'The admin account cannot be deactivated.';
      throw new HttpException(
        { code: ErrorCodes.VALIDATION, message, details: { message: [message] } },
        HttpStatus.BAD_REQUEST,
      );
    }

    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query('update users set active = $2 where id = $1', [id, active]);
      if (!active) {
        await client.query('update salons set manager_id = null where manager_id = $1', [id]);
        await client.query('update salons set cluster_id = null where cluster_id = $1', [id]);
        await client.query('delete from sessions where user_id = $1', [id]);
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }

    const updated = await this.pool.query<UserRow>(
      `${USER_ROW_SELECT} where u.id = $1 group by u.id`,
      [id],
    );
    return updated.rows[0]!;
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
