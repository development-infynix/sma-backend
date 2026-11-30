import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { Pool } from 'pg';
import { ErrorCodes } from '../common/codes.js';
import type { CreateUserDto } from './create-user.dto.js';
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

@Injectable()
export class UsersService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /**
   * scope.md §6.2 GET /users: admin sees everyone; a cluster manager sees the
   * salon managers of their own cluster. Never returns password hashes. One statement.
   */
  async list(actor: Actor): Promise<UserRow[]> {
    const result = await this.pool.query<UserRow>(
      `select u.id, u.name, u.role, u.username, u.email, u.phone, u.active,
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
