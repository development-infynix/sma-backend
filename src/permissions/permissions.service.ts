import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type { Actor } from '../auth/actor.js';
import { ErrorCodes } from '../common/codes.js';
import { PG_POOL } from '../db/tokens.js';
import { SettingsLogService } from '../settings-log/settings-log.service.js';
import { isMenuRole, isTabKey, LOCKED_MENUS, orderMenus, TAB_PARENT, TABS, type MenuRole, type PermissionKey } from './menus.js';

/**
 * BR-42: which sidebar menus each role has. Read on every request by the session guard, so
 * a change applies at once. A menu never widens scope (BR-01) or account rules (BR-39).
 */
@Injectable()
export class PermissionsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly log: SettingsLogService,
  ) {}

  async list(): Promise<Record<MenuRole, PermissionKey[]>> {
    const result = await this.pool.query<{ role: string; menu: string }>('select role, menu from role_menus');
    const of = (role: MenuRole) =>
      orderMenus(result.rows.filter((row) => row.role === role).map((row) => row.menu));
    return { cluster: of('cluster'), manager: of('manager'), staff: of('staff'), hr: of('hr') };
  }

  async save(actor: Actor, role: string, menus: PermissionKey[], withNotices = false): Promise<PermissionKey[]> {
    if (!isMenuRole(role)) throw this.invalid('Choose cluster manager, salon manager, staff or HR.');
    // A menu's tabs are dropped with the menu; a menu with tabs cannot stay on with none of them.
    const kept = menus.filter((key) => !isTabKey(key) || menus.includes(TAB_PARENT[key]));
    for (const [menu, tabs] of Object.entries(TABS)) {
      if (kept.includes(menu as PermissionKey) && !tabs.some((tab) => kept.includes(tab))) {
        throw this.invalid('Turn on at least one Sales tab.');
      }
    }
    if (kept.some((menu) => LOCKED_MENUS[role].includes(menu))) {
      throw this.invalid(role === 'hr' ? 'HR can only have Leaves.' : 'Staff cannot have that menu.');
    }
    if (!kept.length) throw this.invalid('Leave at least one menu on.');

    let wanted = orderMenus(kept);
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      // One save at a time, so two cannot mix.
      await client.query("select pg_advisory_xact_lock(hashtext('role_menus'))");
      const rows = await client.query<{ menu: string }>('select menu from role_menus where role = $1', [role]);
      const before = orderMenus(rows.rows.map((row) => row.menu));
      // A screen without Notices leaves it as it was.
      if (!withNotices) wanted = orderMenus([...wanted.filter((menu) => menu !== 'notices'), ...before.filter((menu) => menu === 'notices')]);
      const on = wanted.filter((menu) => !before.includes(menu));
      const off = before.filter((menu) => !wanted.includes(menu));
      if (on.length > 0 || off.length > 0) {
        await client.query('delete from role_menus where role = $1 and menu = any($2::text[])', [role, off]);
        await client.query('insert into role_menus (role, menu) select $1, unnest($2::text[])', [role, on]);
        await this.log.record(client, actor, {
          action: 'permissions_changed',
          role,
          changes: [
            ...(on.length > 0 ? [{ field: 'menusOn', to: on.join(',') }] : []),
            ...(off.length > 0 ? [{ field: 'menusOff', to: off.join(',') }] : []),
          ],
        });
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    return wanted;
  }

  private invalid(message: string): HttpException {
    return new HttpException(
      { code: ErrorCodes.VALIDATION, message, details: { message: [message] } },
      HttpStatus.BAD_REQUEST,
    );
  }
}
