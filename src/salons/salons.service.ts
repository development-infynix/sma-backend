import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { ErrorCodes } from '../common/codes.js';
import { PG_POOL } from '../db/tokens.js';
import type { CreateSalonDto } from './create-salon.dto.js';
import type { UpdateSalonDto } from './update-salon.dto.js';

/** Same shape `GET /bootstrap` returns in `salons`, so the table renders either one. */
export type SalonRow = {
  id: string;
  name: string;
  code: string;
  location: string;
  managerId: string | null;
  clusterId: string | null;
  managerName: string | null;
  clusterName: string | null;
};

type Assignable = { id: string; name: string; role: string; active: boolean };

const SALON_ROW_SELECT = `
  select s.id, s.name, s.code, s.location,
         s.manager_id as "managerId", s.cluster_id as "clusterId",
         manager.name as "managerName", cluster.name as "clusterName"
  from salons s
  left join users manager on manager.id = s.manager_id
  left join users cluster on cluster.id = s.cluster_id
`;

@Injectable()
export class SalonsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /**
   * scope.md §6.2 POST /salons (admin only, enforced by the controller).
   * The manager and cluster manager are optional, but when given they must be an
   * active user of the right role, and a salon manager can only run one salon
   * (`salons_manager_id_unique`, BR-02). A cluster manager may supervise many salons.
   */
  async create(input: CreateSalonDto): Promise<SalonRow> {
    const { manager, cluster } = await this.assign(input.managerId, input.clusterId);

    if (manager) {
      const taken = await this.pool.query('select 1 from salons where manager_id = $1 limit 1', [
        manager.id,
      ]);
      if (taken.rows[0]) throw this.alreadyManages();
    }

    const clash = await this.pool.query('select 1 from salons where code = $1 limit 1', [
      input.code,
    ]);
    if (clash.rows[0]) throw this.taken();

    const id = randomUUID();
    try {
      await this.pool.query(
        `insert into salons (id, name, code, location, manager_id, cluster_id)
         values ($1, $2, $3, $4, $5, $6)`,
        [id, input.name, input.code, input.location, manager?.id ?? null, cluster?.id ?? null],
      );
    } catch (error) {
      // Two admins creating the same code, or allocating the same manager, at once:
      // the unique indexes decide.
      const pgError = error as { code?: string; constraint?: string };
      if (pgError.code === '23505') {
        if (pgError.constraint?.includes('manager')) throw this.alreadyManages();
        if (pgError.constraint?.includes('code')) throw this.taken();
      }
      throw error;
    }

    return {
      id,
      name: input.name,
      code: input.code,
      location: input.location,
      managerId: manager?.id ?? null,
      clusterId: cluster?.id ?? null,
      managerName: manager?.name ?? null,
      clusterName: cluster?.name ?? null,
    };
  }

  /**
   * scope.md §6.2 PATCH /salons/:id (admin only, enforced by the controller).
   * Only what is sent changes; `managerId` / `clusterId` sent as null free the
   * allocation. A salon manager still runs one salon, so a manager already running
   * a *different* salon is refused (BR-02); the salon's own manager is fine.
   */
  async update(id: string, input: UpdateSalonDto): Promise<SalonRow> {
    const current = await this.pool.query<{
      name: string;
      code: string;
      location: string;
      manager_id: string | null;
      cluster_id: string | null;
    }>('select name, code, location, manager_id, cluster_id from salons where id = $1 and archived = false', [id]);
    const before = current.rows[0];
    if (!before) {
      throw new HttpException(
        { code: ErrorCodes.NOT_FOUND, message: 'That salon no longer exists.' },
        HttpStatus.NOT_FOUND,
      );
    }

    const name = input.name ?? before.name;
    const code = input.code ?? before.code;
    const location = input.location ?? before.location;
    const managerId = input.managerId === undefined ? before.manager_id : input.managerId;
    const clusterId = input.clusterId === undefined ? before.cluster_id : input.clusterId;

    if (code !== before.code) {
      const clash = await this.pool.query('select 1 from salons where code = $1 and id <> $2 limit 1', [
        code,
        id,
      ]);
      if (clash.rows[0]) throw this.taken();
    }

    // Only allocations that change are checked, so editing a salon's name still works
    // when its current manager has since been disabled.
    const { manager, cluster } = await this.assign(
      managerId !== before.manager_id ? managerId : undefined,
      clusterId !== before.cluster_id ? clusterId : undefined,
    );

    if (managerId && managerId !== before.manager_id) {
      const taken = await this.pool.query(
        'select 1 from salons where manager_id = $1 and id <> $2 limit 1',
        [managerId, id],
      );
      if (taken.rows[0]) throw this.alreadyManages();
    }

    try {
      await this.pool.query(
        `update salons set name = $2, code = $3, location = $4, manager_id = $5, cluster_id = $6
         where id = $1`,
        [id, name, code, location, managerId, clusterId],
      );
    } catch (error) {
      const pgError = error as { code?: string; constraint?: string };
      if (pgError.code === '23505') {
        if (pgError.constraint?.includes('manager')) throw this.alreadyManages();
        if (pgError.constraint?.includes('code')) throw this.taken();
      }
      throw error;
    }

    const updated = await this.pool.query<SalonRow>(`${SALON_ROW_SELECT} where s.id = $1`, [id]);
    const row = updated.rows[0]!;
    return {
      ...row,
      managerName: row.managerName ?? manager?.name ?? null,
      clusterName: row.clusterName ?? cluster?.name ?? null,
    };
  }

  /**
   * scope.md §6.2 DELETE /salons/:id (admin only). Salons are never hard-deleted
   * (§1144, Q9): the row is archived so its records and history stay, and it drops
   * out of bootstrap, the Salons table and everyone's scope. Its manager and cluster
   * manager are freed, so the manager can be given another salon. The code stays
   * reserved by the archived row.
   */
  async archive(id: string): Promise<{ id: string; archived: true }> {
    const result = await this.pool.query(
      `update salons set archived = true, manager_id = null, cluster_id = null
       where id = $1 and archived = false
       returning id`,
      [id],
    );
    if (!result.rows[0]) {
      throw new HttpException(
        { code: ErrorCodes.NOT_FOUND, message: 'That salon no longer exists.' },
        HttpStatus.NOT_FOUND,
      );
    }
    return { id, archived: true };
  }

  /**
   * Validates the optional allocations in one query. Unknown ids and wrong roles are
   * 400 VALIDATION (the form shows the message); a manager who already runs a salon
   * is 409 CONFLICT naming the field, like the users conflicts.
   */
  private async assign(
    managerId: string | null | undefined,
    clusterId: string | null | undefined,
  ): Promise<{ manager: Assignable | null; cluster: Assignable | null }> {
    const ids = [managerId, clusterId].filter((id): id is string => Boolean(id));
    if (ids.length === 0) return { manager: null, cluster: null };

    const result = await this.pool.query<Assignable>(
      'select id, name, role, active from users where id = any($1::text[])',
      [ids],
    );
    const byId = new Map(result.rows.map((row) => [row.id, row]));

    const pick = (id: string | null | undefined, role: 'manager' | 'cluster', label: string) => {
      if (!id) return null;
      const user = byId.get(id);
      if (!user) throw this.invalid(`That ${label} does not exist.`);
      if (user.role !== role) {
        throw this.invalid(
          role === 'manager'
            ? 'Choose a salon manager; that account is not one.'
            : 'Choose a cluster manager; that account is not one.',
        );
      }
      if (!user.active) throw this.invalid(`That ${label}'s account is disabled.`);
      return user;
    };

    return {
      manager: pick(managerId, 'manager', 'salon manager'),
      cluster: pick(clusterId, 'cluster', 'cluster manager'),
    };
  }

  private invalid(message: string): HttpException {
    return new HttpException(
      { code: ErrorCodes.VALIDATION, message, details: { message: [message] } },
      HttpStatus.BAD_REQUEST,
    );
  }

  private taken(): HttpException {
    return new HttpException(
      {
        code: ErrorCodes.CONFLICT,
        message: 'That code is already used by another salon.',
        details: { field: 'code' },
      },
      HttpStatus.CONFLICT,
    );
  }

  private alreadyManages(): HttpException {
    return new HttpException(
      {
        code: ErrorCodes.CONFLICT,
        message: 'That manager already runs another salon. Pick someone else, or edit that salon.',
        details: { field: 'managerId' },
      },
      HttpStatus.CONFLICT,
    );
  }
}
