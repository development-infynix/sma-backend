import { randomBytes } from 'node:crypto';
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { Pool } from 'pg';
import { ErrorCodes } from '../common/codes.js';
import { PG_POOL } from '../db/tokens.js';
import type { Actor, Role } from './actor.js';
import { isRole } from './actor.js';
import { LoginLimiter } from './login-limiter.js';
import { orderMenus } from '../permissions/menus.js';
import { hashSessionToken, SESSION_TTL_SECONDS } from './cookie.js';
import { actorSalon, SettingsLogService } from '../settings-log/settings-log.service.js';

type UserRow = {
  id: string;
  name: string;
  role: string;
  password_hash: string;
  active: boolean;
};

type AccessRow = { salonIds: string[]; menus: string[] };
type BootstrapRow = {
  salons: Array<Record<string, unknown>>;
  settings: Record<string, string>;
  day_checklists: Array<Record<string, unknown>>;
  closing_checklist: Record<string, unknown> | null;
  deepclean_checklist: Record<string, unknown> | null;
};

const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
const dummyPasswordHash = bcrypt.hash('not-a-real-account-password', 10);

function codedException(status: HttpStatus, code: string, message: string): HttpException {
  return new HttpException({ code, message }, status);
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly limiter: LoginLimiter,
    private readonly log: SettingsLogService,
  ) {}

  async login(
    username: string,
    password: string,
    ip: string | undefined,
    userAgent: string | undefined,
  ): Promise<{ token: string; user: Actor }> {
    const forgive = this.limiter.begin(ip, username);
    try {
      const signedIn = await this.signIn(username, password, ip, userAgent);
      forgive();
      return signedIn;
    } catch (error) {
      // Only wrong credentials count as a failed attempt.
      const wrong = error instanceof HttpException && error.getStatus() === HttpStatus.UNAUTHORIZED.valueOf();
      if (!wrong) forgive();
      throw error;
    }
  }

  private async signIn(
    username: string,
    password: string,
    ip: string | undefined,
    userAgent: string | undefined,
  ): Promise<{ token: string; user: Actor }> {
    const result = await this.pool.query<UserRow>(
      `select id, name, role, password_hash, active
       from users
       where lower(username) = $1
       order by (username = $1) desc
       limit 1`,
      [username],
    );
    const user = result.rows[0];

    if (!user) {
      await bcrypt.compare(password, await dummyPasswordHash);
      throw codedException(
        HttpStatus.UNAUTHORIZED,
        ErrorCodes.UNAUTHORIZED,
        'Username or password is incorrect.',
      );
    }

    if (!(await bcrypt.compare(password, user.password_hash))) {
      throw codedException(
        HttpStatus.UNAUTHORIZED,
        ErrorCodes.UNAUTHORIZED,
        'Username or password is incorrect.',
      );
    }

    // After the password check, so only the account's owner learns it is disabled.
    if (!user.active) {
      throw codedException(
        HttpStatus.FORBIDDEN,
        ErrorCodes.ACCOUNT_DISABLED,
        'This account is disabled.',
      );
    }

    const role = this.readRole(user.role);
    const actor = await this.resolveActor(user, role);
    const token = randomBytes(32).toString('base64url');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

    const saved = await this.pool.query(
      // The log entry (BR-41) is part of the same statement. The session is made only if the password
      // checked is still the account's and it is still active, holding the row so a password reset or
      // deactivation running at the same moment waits for it, then signs it out (gap 16).
      `with still_valid as (
         select id from users where id = $2 and password_hash = $10 and active for share
       ), session as (
         insert into sessions (id, user_id, created_at, last_seen_at, expires_at, user_agent, ip)
         select $1, id, $3, $3, $4, $5, $6 from still_valid
         returning user_id
       )
       insert into settings_log (action, actor_id, actor_name, actor_role, actor_salon_id)
       select 'signed_in', user_id, $7, $8, $9 from session`,
      [
        hashSessionToken(token),
        user.id,
        now,
        expiresAt,
        userAgent ?? null,
        ip ?? null,
        actor.name,
        actor.role,
        actorSalon(actor),
        user.password_hash,
      ],
    );
    // The password was reset, or the account disabled, between the check and now.
    if (!saved.rowCount) {
      throw codedException(HttpStatus.UNAUTHORIZED, ErrorCodes.UNAUTHORIZED, 'Username or password is incorrect.');
    }

    return { token, user: actor };
  }

  async logout(actor: Actor, sessionId: string): Promise<{ ok: true }> {
    await this.pool.query(
      `with ended as (delete from sessions where id = $1 returning user_id)
       insert into settings_log (action, actor_id, actor_name, actor_role, actor_salon_id)
       select 'signed_out', user_id, $2, $3, $4 from ended`,
      [sessionId, actor.name, actor.role, actorSalon(actor)],
    );
    return { ok: true };
  }

  /**
   * Someone changing their own password. They prove the current one, so an unattended open
   * session is not enough; wrong guesses are limited like sign-ins. Their other sessions
   * end, this one stays.
   */
  async changePassword(
    actor: Actor,
    currentPassword: string,
    newPassword: string,
    keepSessionId: string,
    ip: string | undefined,
  ): Promise<{ ok: true }> {
    const forgive = this.limiter.begin(ip, `password:${actor.id}`);
    let wrong = false;
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const result = await client.query<{ password_hash: string }>(
        'select password_hash from users where id = $1 for update',
        [actor.id],
      );
      if (!(await bcrypt.compare(currentPassword, result.rows[0]!.password_hash))) {
        wrong = true;
        // 400, not 401: they are signed in.
        throw this.badField('currentPassword', 'That is not your current password.');
      }
      if (newPassword === currentPassword) {
        throw this.badField('newPassword', 'Choose a password different from your current one.');
      }
      await client.query('update users set password_hash = $2 where id = $1', [
        actor.id,
        await bcrypt.hash(newPassword, 10),
      ]);
      await client.query('delete from sessions where user_id = $1 and id <> $2', [actor.id, keepSessionId]);
      await this.log.record(client, actor, {
        action: 'password_changed',
        user: { id: actor.id, name: actor.name, role: actor.role },
      });
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
      if (!wrong) forgive();
    }
    return { ok: true };
  }

  private badField(field: string, message: string): HttpException {
    return new HttpException(
      { code: ErrorCodes.VALIDATION, message, details: { field, message: [message] } },
      HttpStatus.BAD_REQUEST,
    );
  }

  async bootstrap(actor: Actor) {
    const result = await this.pool.query<BootstrapRow>(
      `with scoped_salons as (
         select s.id, s.name, s.code, s.location,
                s.manager_id as "managerId", s.cluster_id as "clusterId",
                manager.name as "managerName", cluster.name as "clusterName",
                s.open_time as "openTime", s.close_time as "closeTime"
         from salons s
         left join users manager on manager.id = s.manager_id
         left join users cluster on cluster.id = s.cluster_id
         where s.archived = false
           and (
             $1 in ('admin', 'hr')
             or ($1 = 'cluster' and s.cluster_id = $2)
             or ($1 = 'manager' and s.manager_id = $2)
             or ($1 = 'staff' and s.id = (select salon_id from users where id = $2))
           )
       ), checklist_rows as (
         select l.id, l.kind, l.name, l.sort,
                coalesce(
                  json_agg(json_build_object('id', i.id, 'text', i.text, 'sort', i.sort)
                           order by i.sort) filter (where i.id is not null),
                  '[]'::json
                ) as items
         from lists l
         left join list_items i on i.list_id = l.id
         group by l.id, l.kind, l.name, l.sort
       )
       select
         coalesce((select json_agg(to_jsonb(s) order by s.name) from scoped_salons s), '[]'::json) as salons,
         coalesce((select json_object_agg(key, value) from settings), '{}'::json) as settings,
         coalesce((select json_agg(json_build_object('id', id, 'name', name, 'items', items) order by sort)
                   from checklist_rows where kind = 'day'), '[]'::json) as day_checklists,
         (select json_build_object('id', id, 'name', name, 'items', items)
          from checklist_rows where kind = 'closing' order by sort limit 1) as closing_checklist,
         (select json_build_object('id', id, 'name', name, 'items', items)
          from checklist_rows where kind = 'deepclean' order by sort limit 1) as deepclean_checklist`,
      [actor.role, actor.id],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Bootstrap query returned no result');
    }

    // Staff and HR see neither settings nor checklists (auth-plan.md §5, leave-module.md L18).
    if (actor.role === 'staff' || actor.role === 'hr') {
      return {
        user: actor,
        salons: row.salons,
        settings: {},
        checklists: { day: [], closing: null, deepclean: null },
        unreadCount: 0,
      };
    }

    return {
      user: actor,
      salons: row.salons,
      settings: {
        chain: row.settings.chain ?? 'cluster_admin',
        closingRule: row.settings.closing_rule ?? 'submitted',
        openTime: row.settings.open_time ?? '09:30',
        dcStart: row.settings.dc_start ?? '',
        dcEvery: Number(row.settings.dc_every ?? 14),
        dcWindow: Number(row.settings.dc_window ?? 2),
      },
      // Only for roles with the Checklists menu on (Permissions): switching it off hides the lists too (gap 17).
      checklists: actor.menus.includes('checklists')
        ? { day: row.day_checklists, closing: row.closing_checklist, deepclean: row.deepclean_checklist }
        : { day: [], closing: null, deepclean: null },
      unreadCount: 0,
    };
  }

  private readRole(value: string): Role {
    if (!isRole(value)) {
      throw new Error('User has an unsupported role');
    }
    return value;
  }

  private async resolveActor(user: UserRow, role: Role): Promise<Actor> {
    const result = await this.pool.query<AccessRow>(
      `select array(
                select id from salons
                where archived = false
                  and (
                    $1 in ('admin', 'hr')
                    or ($1 = 'cluster' and cluster_id = $2)
                    or ($1 = 'manager' and manager_id = $2)
                    or ($1 = 'staff' and id = (select salon_id from users where id = $2))
                  )
                order by id
              ) as "salonIds",
              array(select menu from role_menus where role = $1) as menus`,
      [role, user.id],
    );
    const { salonIds, menus } = result.rows[0]!;

    return {
      id: user.id,
      name: user.name,
      role,
      salonIds,
      clusterSalonIds: role === 'cluster' ? salonIds : [],
      menus: orderMenus(menus),
    };
  }
}
