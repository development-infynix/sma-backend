import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { ErrorCodes } from '../common/codes.js';
import type { Actor, Role } from '../auth/actor.js';
import { PG_POOL } from '../db/tokens.js';
import { PointsSweeper } from '../points/points.sweeper.js';
import { changedFields, SettingsLogService, type LogSalon } from '../settings-log/settings-log.service.js';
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
  openTime: string | null;
  closeTime: string | null;
};

/** The salon a manager was moved off (BR-02), so the UI can say so. */
export type Displaced = { salonId: string; salonName: string };
export type SavedSalon = SalonRow & { displaced?: Displaced };

type LockedSalon = {
  id: string;
  name: string;
  code: string;
  location: string;
  manager_id: string | null;
  cluster_id: string | null;
  open_time: string | null;
  close_time: string | null;
  archived: boolean;
};

type Assignable = { id: string; name: string; role: string; active: boolean };

const SALON_ROW_SELECT = `
  select s.id, s.name, s.code, s.location,
         s.manager_id as "managerId", s.cluster_id as "clusterId",
         manager.name as "managerName", cluster.name as "clusterName",
         s.open_time as "openTime", s.close_time as "closeTime"
  from salons s
  left join users manager on manager.id = s.manager_id
  left join users cluster on cluster.id = s.cluster_id
`;

@Injectable()
export class SalonsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly log: SettingsLogService,
    private readonly points: PointsSweeper,
  ) {}

  /**
   * scope.md §6.2 POST /salons (admin only, enforced by the controller).
   * The manager and cluster manager are optional, but when given they must be an
   * active user of the right role. A salon manager runs one salon, so one who already
   * runs a salon is moved off it and that salon is reported as `displaced` (BR-02).
   * A cluster manager may supervise many salons.
   */
  async create(actor: Actor, input: CreateSalonDto): Promise<SavedSalon> {
    const openTime = input.openTime ?? null;
    const closeTime = input.closeTime ?? null;
    this.checkHours(openTime, closeTime);
    const created = await this.inTransaction(async (client) => {
      const users = await this.lockUsers(client, [input.managerId, input.clusterId]);
      const { manager, cluster } = this.check(users, input.managerId, input.clusterId);

      const clash = await client.query('select 1 from salons where code = $1 and archived = false limit 1', [input.code]);
      if (clash.rows[0]) throw this.taken();

      const held = manager ? await this.lockSalons(client, null, manager.id) : [];
      const displaced = await this.release(client, held);

      const id = randomUUID();
      await client.query(
        `insert into salons (id, name, code, location, manager_id, cluster_id, open_time, close_time)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          id,
          input.name,
          input.code,
          input.location,
          manager?.id ?? null,
          cluster?.id ?? null,
          openTime,
          closeTime,
        ],
      );
      const salon = { id, name: input.name };
      await this.log.record(client, actor, { action: 'salon_created', salon });
      await this.logAssignment(client, actor, salon, 'manager', null, manager?.id ?? null, displaced);
      await this.logAssignment(client, actor, salon, 'cluster', null, cluster?.id ?? null);

      return {
        id,
        name: input.name,
        code: input.code,
        location: input.location,
        managerId: manager?.id ?? null,
        clusterId: cluster?.id ?? null,
        managerName: manager?.name ?? null,
        clusterName: cluster?.name ?? null,
        openTime,
        closeTime,
        ...(displaced && { displaced }),
      };
    });
    this.points.requestSweep();
    return created;
  }

  /**
   * scope.md §6.2 PATCH /salons/:id (admin only, enforced by the controller).
   * Only what is sent changes; `managerId` / `clusterId` sent as null free the
   * allocation. A manager who runs a *different* salon is moved off it, reported as
   * `displaced` (BR-02). The rows are locked first (users, then salons), so a
   * concurrent disable, archive or move cannot be overwritten with stale values.
   */
  async update(actor: Actor, id: string, input: UpdateSalonDto): Promise<SavedSalon> {
    const saved = await this.inTransaction(async (client) => {
      const users = await this.lockUsers(client, [input.managerId, input.clusterId]);
      const locked = await this.lockSalons(client, id, input.managerId ?? null);
      const before = locked.find((salon) => salon.id === id);
      if (!before || before.archived) {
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
      const openTime = input.openTime === undefined ? before.open_time : input.openTime;
      const closeTime = input.closeTime === undefined ? before.close_time : input.closeTime;
      this.checkHours(openTime, closeTime);

      if (code !== before.code) {
        const clash = await client.query(
          'select 1 from salons where code = $1 and id <> $2 and archived = false limit 1',
          [code, id],
        );
        if (clash.rows[0]) throw this.taken();
      }

      // Only allocations that change are checked, so editing a salon's name still works
      // when its current manager has since been disabled.
      this.check(
        users,
        managerId !== before.manager_id ? managerId : undefined,
        clusterId !== before.cluster_id ? clusterId : undefined,
      );

      const displaced = await this.release(
        client,
        locked.filter((salon) => salon.id !== id),
      );
      await client.query(
        `update salons set name = $2, code = $3, location = $4, manager_id = $5, cluster_id = $6,
                open_time = $7, close_time = $8
         where id = $1`,
        [id, name, code, location, managerId, clusterId, openTime, closeTime],
      );
      const salon = { id, name };
      const changes = changedFields(
        {
          name: before.name,
          code: before.code,
          location: before.location,
          openTime: before.open_time,
          closeTime: before.close_time,
        },
        { name, code, location, openTime, closeTime },
      );
      if (changes.length > 0) {
        await this.log.record(client, actor, { action: 'salon_edited', salon, changes });
      }
      await this.logAssignment(client, actor, salon, 'manager', before.manager_id, managerId, displaced);
      await this.logAssignment(client, actor, salon, 'cluster', before.cluster_id, clusterId);

      const updated = await client.query<SalonRow>(`${SALON_ROW_SELECT} where s.id = $1`, [id]);
      return { ...updated.rows[0]!, ...(displaced && { displaced }) };
    });
    this.points.requestSweep();
    return saved;
  }

  /**
   * scope.md §6.2 DELETE /salons/:id (admin only). Salons are never hard-deleted
   * (§1144, Q9): the row is archived so its records and history stay, and it drops
   * out of bootstrap, the Salons table and everyone's scope. Its manager and cluster
   * manager are freed, so the manager can be given another salon, and its staff are left
   * without a salon (BR-39). Its code can be used again by another salon.
   */
  async archive(actor: Actor, id: string): Promise<{ id: string; archived: true }> {
    await this.inTransaction(async (client) => {
      // Users before salons, like every other write here.
      await client.query('select 1 from users where salon_id = $1 order by id for no key update', [id]);
      const result = await client.query<LockedSalon>(
        `select id, name, manager_id, cluster_id from salons
         where id = $1 and archived = false for update`,
        [id],
      );
      const before = result.rows[0];
      if (!before) {
        throw new HttpException(
          { code: ErrorCodes.NOT_FOUND, message: 'That salon no longer exists.' },
          HttpStatus.NOT_FOUND,
        );
      }
      await client.query(
        'update salons set archived = true, manager_id = null, cluster_id = null where id = $1',
        [id],
      );
      const staff = await client.query<{ id: string; name: string }>(
        'update users set salon_id = null where salon_id = $1 returning id, name',
        [id],
      );
      const salon = { id, name: before.name };
      await this.log.record(client, actor, { action: 'salon_deleted', salon });
      await this.logAssignment(client, actor, salon, 'manager', before.manager_id, null);
      await this.logAssignment(client, actor, salon, 'cluster', before.cluster_id, null);
      for (const person of staff.rows) {
        await this.log.record(client, actor, {
          action: 'salon_assigned',
          user: { ...person, role: 'staff' },
          from: salon,
        });
      }
    });
    this.points.requestSweep();
    return { id, archived: true };
  }

  /** One entry for whoever left the salon and one for whoever joined it (BR-41). */
  private async logAssignment(
    client: PoolClient,
    actor: Actor,
    salon: LogSalon,
    role: Extract<Role, 'manager' | 'cluster'>,
    oldId: string | null,
    newId: string | null,
    displaced?: Displaced,
  ): Promise<void> {
    if (oldId === newId) return;
    const people = await client.query<{ id: string; name: string }>(
      'select id, name from users where id = any($1::text[])',
      [[oldId, newId]],
    );
    const find = (id: string | null) => people.rows.find((person) => person.id === id);
    const left = find(oldId);
    if (left) {
      await this.log.record(client, actor, { action: 'salon_assigned', user: { ...left, role }, from: salon });
    }
    const joined = find(newId);
    if (joined) {
      await this.log.record(client, actor, {
        action: 'salon_assigned',
        user: { ...joined, role },
        from: displaced && { id: displaced.salonId, name: displaced.salonName },
        to: salon,
      });
    }
  }

  /** Runs `work` in one transaction; unique-index clashes become a clean 409. */
  private async inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const result = await work(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      const pgError = error as { code?: string; constraint?: string };
      if (pgError.code === '23505') {
        if (pgError.constraint?.includes('manager')) throw this.managerBusy();
        if (pgError.constraint?.includes('code')) throw this.taken();
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Locks the people being allocated, so nobody can disable, re-role or move them until
   * this save commits. Users are always locked before salons, as in users.service.
   */
  private async lockUsers(
    client: PoolClient,
    ids: Array<string | null | undefined>,
  ): Promise<Map<string, Assignable>> {
    const wanted = ids.filter((id): id is string => Boolean(id));
    if (wanted.length === 0) return new Map();
    const result = await client.query<Assignable>(
      `select id, name, role, active from users
       where id = any($1::text[]) order by id for no key update`,
      [wanted],
    );
    return new Map(result.rows.map((row) => [row.id, row]));
  }

  /** Locks the salon being edited and the one `managerId` runs, in id order. */
  private async lockSalons(
    client: PoolClient,
    id: string | null,
    managerId: string | null,
  ): Promise<LockedSalon[]> {
    const result = await client.query<LockedSalon>(
      `select id, name, code, location, manager_id, cluster_id, open_time, close_time, archived
       from salons
       where id = $1 or manager_id = $2 order by id for update`,
      [id, managerId],
    );
    return result.rows;
  }

  /** Frees the salon the manager is leaving (at most one: `salons_manager_id_unique`). */
  private async release(client: PoolClient, held: LockedSalon[]): Promise<Displaced | undefined> {
    const old = held[0];
    if (!old) return undefined;
    await client.query('update salons set manager_id = null where id = $1', [old.id]);
    return { salonId: old.id, salonName: old.name };
  }

  /** Unknown ids, wrong roles and disabled accounts are 400 VALIDATION. */
  private check(
    users: Map<string, Assignable>,
    managerId: string | null | undefined,
    clusterId: string | null | undefined,
  ): { manager: Assignable | null; cluster: Assignable | null } {
    const pick = (id: string | null | undefined, role: 'manager' | 'cluster', label: string) => {
      if (!id) return null;
      const user = users.get(id);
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

  /** Both are HH:MM, so they compare as text. Salons close the same day they open. */
  private checkHours(openTime: string | null, closeTime: string | null): void {
    if (openTime && closeTime && closeTime <= openTime) {
      throw this.invalid('Closing time must be after opening time.');
    }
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

  private managerBusy(): HttpException {
    return new HttpException(
      {
        code: ErrorCodes.CONFLICT,
        message: 'That manager was just given another salon. Try again.',
        details: { field: 'managerId' },
      },
      HttpStatus.CONFLICT,
    );
  }
}
