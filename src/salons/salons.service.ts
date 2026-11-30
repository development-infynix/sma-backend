import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { ErrorCodes } from '../common/codes.js';
import { PG_POOL } from '../db/tokens.js';
import type { CreateSalonDto } from './create-salon.dto.js';

/** Same shape `GET /bootstrap` returns in `salons`, so the table renders either one. */
export type SalonRow = {
  id: string;
  name: string;
  code: string;
  location: string;
  managerName: string | null;
  clusterName: string | null;
};

type Assignable = { id: string; name: string; role: string; active: boolean };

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
      managerName: manager?.name ?? null,
      clusterName: cluster?.name ?? null,
    };
  }

  /**
   * Validates the optional allocations in one query. Unknown ids and wrong roles are
   * 400 VALIDATION (the form shows the message); a manager who already runs a salon
   * is 409 CONFLICT naming the field, like the users conflicts.
   */
  private async assign(
    managerId: string | undefined,
    clusterId: string | undefined,
  ): Promise<{ manager: Assignable | null; cluster: Assignable | null }> {
    const ids = [managerId, clusterId].filter((id): id is string => Boolean(id));
    if (ids.length === 0) return { manager: null, cluster: null };

    const result = await this.pool.query<Assignable>(
      'select id, name, role, active from users where id = any($1::text[])',
      [ids],
    );
    const byId = new Map(result.rows.map((row) => [row.id, row]));

    const pick = (id: string | undefined, role: 'manager' | 'cluster', label: string) => {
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
