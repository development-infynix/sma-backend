import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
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
}
