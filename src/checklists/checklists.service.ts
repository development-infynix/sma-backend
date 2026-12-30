import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { ErrorCodes } from '../common/codes.js';
import { addDays, todayInKolkata } from '../common/dates.js';
import { PG_POOL } from '../db/tokens.js';
import { awardApprovalPoints } from '../points/applications.js';
import { awardChecklistPoints } from '../points/points.service.js';
import { PointsSweeper } from '../points/points.sweeper.js';

/** `points`: optional; null gives none. */
export type ChecklistItem = { id: string; text: string; points: number | null };
/** An item as a new checklist takes it in: its text, and its points (null or left out: none). */
export type NewItem = { text: string; points?: number | null };
/**
 * `points`: the sum of its items' (null when none has any): what each of the salon's staff and its
 * manager earn for an approved day (points.md).
 */
export type Checklist = { id: string; name: string; points: number | null; items: ChecklistItem[] };
/**
 * Checklist config: India times (HH:MM) after which the day's checklist cannot change / be
 * approved (null: no limit), and weekdays with no checklist (0 Sunday … 6 Saturday).
 */
export type Deadlines = {
  submitBy: string | null;
  approveBy: string | null;
  exemptDays: number[];
  /** Admin approves after the cluster manager; off: the cluster manager's approval is final. */
  adminApproval: boolean;
  /** Off: cluster managers only view, and admin approves alone. One of the two is always on. */
  clusterApproval: boolean;
};

export const SUBMIT_BY = 'checklist_submit_by';
export const APPROVE_BY = 'checklist_approve_by';
/** 'off' turns admin approval off; anything else (or no row) keeps it on. */
export const ADMIN_APPROVAL = 'checklist_admin_approval';
/** 'off': cluster managers only view; anything else (or no row) keeps their approval on. */
export const CLUSTER_APPROVAL = 'checklist_cluster_approval';
/** The cluster manager's switch as SQL, read where it is used. */
export const CLUSTER_ON = `(coalesce((select value from settings where key = '${CLUSTER_APPROVAL}'), '') <> 'off')`;

/** "0,6" → [0, 6] */
export function parseDays(value: string | null | undefined): number[] {
  return (value ?? '').split(',').filter(Boolean).map(Number).filter((day) => day >= 0 && day <= 6).sort((a, b) => a - b);
}

/** The latest days off (the ones from tomorrow): what the checklist Config tab and Reports settings edit. */
export async function latestDaysOff(client: Pool | PoolClient): Promise<number[]> {
  const off = await client.query<{ days: string }>('select days from checklist_days_off order by from_date desc limit 1');
  return parseDays(off.rows[0]?.days);
}

/**
 * Days off are dated and shared by checklists and reports (reports-plan.md D12): a change starts
 * tomorrow, so today and past days keep the days off they had. Call inside a transaction.
 */
export async function writeDaysOff(client: PoolClient, exemptDays: number[]): Promise<void> {
  const days = [...new Set(exemptDays)].sort((a, b) => a - b).join(',');
  const latest = await client.query<{ days: string }>('select days from checklist_days_off order by from_date desc limit 1');
  if ((latest.rows[0]?.days ?? '') === days) return;
  await client.query(
    `insert into checklist_days_off (from_date, days) values ($1, $2)
     on conflict (from_date) do update set days = excluded.days`,
    [addDays(todayInKolkata(), 1), days],
  );
}

/** Whether a date is a day off, by the days off in force on it. */
export async function isDayOff(client: Pool | PoolClient, date: string): Promise<boolean> {
  const result = await client.query<{ days: string }>(
    'select days from checklist_days_off where from_date <= $1 order by from_date desc limit 1',
    [date],
  );
  return parseDays(result.rows[0]?.days).includes(new Date(`${date}T00:00:00Z`).getUTCDay());
}

/**
 * The salon day's checklists (lists of kind `day`). Admin edits them; edits apply to days
 * started afterwards, because each day keeps a copy of its items (BR-16). Every list keeps at
 * least one item, and at least one list remains.
 */
@Injectable()
export class ChecklistsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly points: PointsSweeper,
  ) {}

  async list(client: Pool | PoolClient = this.pool): Promise<Checklist[]> {
    const result = await client.query<Checklist>(
      `select l.id, l.name, sum(i.points)::int as points,
              coalesce(json_agg(json_build_object('id', i.id, 'text', i.text, 'points', i.points) order by i.sort, i.id)
                       filter (where i.id is not null), '[]') as items
       from lists l
       left join list_items i on i.list_id = l.id
       where l.kind = 'day'
       group by l.id
       order by l.sort, l.id`,
    );
    return result.rows;
  }

  async deadlines(client: Pool | PoolClient = this.pool): Promise<Deadlines> {
    const result = await client.query<{ key: string; value: string }>(
      'select key, value from settings where key = any($1::text[])',
      [[SUBMIT_BY, APPROVE_BY, ADMIN_APPROVAL, CLUSTER_APPROVAL]],
    );
    const value = (key: string) => result.rows.find((row) => row.key === key)?.value || null;
    return {
      submitBy: value(SUBMIT_BY),
      approveBy: value(APPROVE_BY),
      exemptDays: await latestDaysOff(client),
      adminApproval: value(ADMIN_APPROVAL) !== 'off',
      clusterApproval: value(CLUSTER_APPROVAL) !== 'off',
    };
  }

  /** Admin: the whole config at once; approvals must close after the checklists do. */
  async saveDeadlines(
    deadlines: Omit<Deadlines, 'adminApproval' | 'clusterApproval'> & Partial<Pick<Deadlines, 'adminApproval' | 'clusterApproval'>>,
  ): Promise<Deadlines> {
    const { submitBy, approveBy, exemptDays, adminApproval, clusterApproval } = deadlines;
    if (submitBy && approveBy && approveBy <= submitBy) {
      const message = 'Approvals must close after the checklists close.';
      throw new HttpException({ code: ErrorCodes.VALIDATION, message, details: { message: [message] } }, HttpStatus.BAD_REQUEST);
    }
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const saved = await this.deadlines(client);
      if (!(adminApproval ?? saved.adminApproval) && !(clusterApproval ?? saved.clusterApproval)) {
        const message = 'Keep at least one approval on: the cluster manager or admin.';
        throw new HttpException({ code: ErrorCodes.VALIDATION, message, details: { message: [message] } }, HttpStatus.BAD_REQUEST);
      }
      await writeDaysOff(client, exemptDays);
      // Switching admin approval off: days waiting for admin are final with the cluster manager's approval.
      // They stay approved if it is switched back on, and give their points now (points.md).
      if (adminApproval === false) {
        const waiting = `c.level = 'cluster' and not c.final
             and not exists (select 1 from record_approvals a where a.record_id = c.record_id and a.level = 'admin')
             and not exists (select 1 from record_rejections x where x.record_id = c.record_id)`;
        // Locked first, as an approval or rejection does, so admin deciding one right now is seen below.
        await client.query(
          `select 1 from records r where exists (select 1 from record_approvals c where c.record_id = r.id and ${waiting})
           order by r.id for update of r`,
        );
        const final = await client.query<{ id: string }>(
          `update record_approvals c set final = true where ${waiting} returning c.record_id as id`,
        );
        for (const { id } of final.rows) {
          await awardChecklistPoints(client, id);
          await awardApprovalPoints(client, id);
        }
      }
      const pairs = [
        [SUBMIT_BY, submitBy],
        [APPROVE_BY, approveBy],
        ...(adminApproval === undefined ? [] : [[ADMIN_APPROVAL, adminApproval ? 'on' : 'off'] as const]),
        ...(clusterApproval === undefined ? [] : [[CLUSTER_APPROVAL, clusterApproval ? 'on' : 'off'] as const]),
      ] as const;
      for (const [key, value] of pairs) {
        await client.query(
          `insert into settings (key, value) values ($1, $2)
           on conflict (key) do update set value = excluded.value`,
          [key, value ?? ''],
        );
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    this.points.requestSweep();
    return this.deadlines();
  }

  createList(name: string, items: NewItem[]): Promise<Checklist[]> {
    return this.edit(async (client) => {
      const id = randomUUID();
      await client.query(
        `insert into lists (id, kind, name, sort)
         select $1, 'day', $2, coalesce(max(sort), 0) + 1 from lists where kind = 'day'`,
        [id, name],
      );
      for (const [index, item] of items.entries()) {
        await client.query('insert into list_items (id, list_id, text, sort, points) values ($1, $2, $3, $4, $5)', [
          randomUUID(),
          id,
          item.text,
          index + 1,
          item.points ?? null,
        ]);
      }
    });
  }

  renameList(id: string, name: string): Promise<Checklist[]> {
    return this.edit(async (client) => {
      await this.dayList(client, id);
      await client.query('update lists set name = $2 where id = $1', [id, name]);
    });
  }

  /** An item's points (null: none). Days already started keep the points they started with. */
  setItemPoints(itemId: string, points: number | null): Promise<Checklist[]> {
    return this.edit(async (client) => {
      await this.dayItem(client, itemId);
      await client.query('update list_items set points = $2 where id = $1', [itemId, points]);
    });
  }

  deleteList(id: string): Promise<Checklist[]> {
    return this.edit(async (client) => {
      await this.dayList(client, id);
      const count = await client.query<{ n: number }>("select count(*)::int as n from lists where kind = 'day'");
      if (count.rows[0]!.n <= 1) throw this.last('Keep at least one checklist.');
      await client.query('delete from list_items where list_id = $1', [id]);
      await client.query('delete from lists where id = $1', [id]);
    });
  }

  orderLists(ids: string[]): Promise<Checklist[]> {
    return this.edit(async (client) => {
      const current = await client.query<{ id: string }>("select id from lists where kind = 'day'");
      this.sameIds(current.rows.map((row) => row.id), ids);
      for (const [index, id] of ids.entries()) {
        await client.query('update lists set sort = $2 where id = $1', [id, index + 1]);
      }
    });
  }

  addItem(listId: string, text: string): Promise<Checklist[]> {
    return this.edit(async (client) => {
      await this.dayList(client, listId);
      await client.query(
        `insert into list_items (id, list_id, text, sort)
         select $1, $2, $3, coalesce(max(sort), 0) + 1 from list_items where list_id = $2`,
        [randomUUID(), listId, text],
      );
    });
  }

  renameItem(itemId: string, text: string): Promise<Checklist[]> {
    return this.edit(async (client) => {
      await this.dayItem(client, itemId);
      await client.query('update list_items set text = $2 where id = $1', [itemId, text]);
    });
  }

  deleteItem(itemId: string): Promise<Checklist[]> {
    return this.edit(async (client) => {
      const listId = await this.dayItem(client, itemId);
      const count = await client.query<{ n: number }>('select count(*)::int as n from list_items where list_id = $1', [listId]);
      if (count.rows[0]!.n <= 1) throw this.last('A checklist needs at least one item. Delete the checklist instead.');
      await client.query('delete from list_items where id = $1', [itemId]);
    });
  }

  orderItems(listId: string, ids: string[]): Promise<Checklist[]> {
    return this.edit(async (client) => {
      await this.dayList(client, listId);
      const current = await client.query<{ id: string }>('select id from list_items where list_id = $1', [listId]);
      this.sameIds(current.rows.map((row) => row.id), ids);
      for (const [index, id] of ids.entries()) {
        await client.query('update list_items set sort = $2 where id = $1', [id, index + 1]);
      }
    });
  }

  /**
   * One checklist as it should be, made when it has no id. `removed` names the items taken out on purpose,
   * so one added or deleted by someone else meanwhile is a CONFLICT, never silently lost.
   */
  saveList(list: {
    id?: string;
    name: string;
    items: Array<{ id?: string; text: string; points?: number | null }>;
    removed: string[];
  }): Promise<Checklist[]> {
    return this.edit(async (client) => {
      const id = list.id ?? randomUUID();
      if (list.id === undefined) {
        await client.query(
          `insert into lists (id, kind, name, sort)
           select $1, 'day', $2, coalesce(max(sort), 0) + 1 from lists where kind = 'day'`,
          [id, list.name],
        );
      } else {
        await this.dayList(client, id);
        await client.query('update lists set name = $2 where id = $1', [id, list.name]);
      }
      const current = await client.query<{ id: string }>('select id from list_items where list_id = $1', [id]);
      const gone = new Set(current.rows.map((row) => row.id));
      for (const item of list.items) {
        if (item.id !== undefined && !gone.delete(item.id)) throw this.changed();
      }
      if ([...gone].some((itemId) => !list.removed.includes(itemId))) throw this.changed();

      await client.query('delete from list_items where id = any($1::text[])', [[...gone]]);
      await client.query(
        `insert into list_items (id, list_id, text, points, sort)
         select id, $1, text, points, sort
         from unnest($2::text[], $3::text[], $4::int[]) with ordinality as t (id, text, points, sort)
         on conflict (id) do update set text = excluded.text, points = excluded.points, sort = excluded.sort`,
        [id, list.items.map((item) => item.id ?? randomUUID()), list.items.map((item) => item.text), list.items.map((item) => item.points ?? null)],
      );
    });
  }

  /** One edit at a time, so two cannot both remove the last item; returns the lists after it. */
  private async edit(work: (client: PoolClient) => Promise<void>): Promise<Checklist[]> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query("select pg_advisory_xact_lock(hashtext('checklists'))");
      await work(client);
      const lists = await this.list(client);
      await client.query('commit');
      return lists;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  private async dayList(client: PoolClient, id: string): Promise<void> {
    const found = await client.query("select 1 from lists where id = $1 and kind = 'day'", [id]);
    if (found.rowCount === 0) throw this.notFound('That checklist no longer exists.');
  }

  private async dayItem(client: PoolClient, itemId: string): Promise<string> {
    const found = await client.query<{ list_id: string }>(
      `select i.list_id from list_items i join lists l on l.id = i.list_id
       where i.id = $1 and l.kind = 'day'`,
      [itemId],
    );
    if (!found.rows[0]) throw this.notFound('That item no longer exists.');
    return found.rows[0].list_id;
  }

  private sameIds(current: string[], wanted: string[]): void {
    if (current.length !== wanted.length || current.some((id) => !wanted.includes(id))) {
      const message = 'The order must list every item once. Reload and try again.';
      throw new HttpException({ code: ErrorCodes.VALIDATION, message, details: { message: [message] } }, HttpStatus.BAD_REQUEST);
    }
  }

  private changed(): HttpException {
    const message = 'This checklist was changed somewhere else. Reload the page and try again.';
    return new HttpException({ code: ErrorCodes.CONFLICT, message }, HttpStatus.CONFLICT);
  }

  private notFound(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.NOT_FOUND, message }, HttpStatus.NOT_FOUND);
  }

  private last(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.LAST_ITEM, message }, HttpStatus.BAD_REQUEST);
  }
}
