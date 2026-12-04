import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { ErrorCodes } from '../common/codes.js';
import { PG_POOL } from '../db/tokens.js';

export type ChecklistItem = { id: string; text: string };
export type Checklist = { id: string; name: string; items: ChecklistItem[] };
/**
 * Checklist config: India times (HH:MM) after which the day's checklist cannot change / be
 * approved (null: no limit), and weekdays with no checklist (0 Sunday … 6 Saturday).
 */
export type Deadlines = { submitBy: string | null; approveBy: string | null; exemptDays: number[] };

export const SUBMIT_BY = 'checklist_submit_by';
export const APPROVE_BY = 'checklist_approve_by';
export const EXEMPT_DAYS = 'checklist_exempt_days';

/** "0,6" → [0, 6] */
export function parseDays(value: string | null | undefined): number[] {
  return (value ?? '').split(',').filter(Boolean).map(Number).filter((day) => day >= 0 && day <= 6).sort((a, b) => a - b);
}

/**
 * The salon day's checklists (lists of kind `day`). Admin edits them; edits apply to days
 * started afterwards, because each day keeps a copy of its items (BR-16). Every list keeps at
 * least one item, and at least one list remains.
 */
@Injectable()
export class ChecklistsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async list(client: Pool | PoolClient = this.pool): Promise<Checklist[]> {
    const result = await client.query<Checklist>(
      `select l.id, l.name,
              coalesce(json_agg(json_build_object('id', i.id, 'text', i.text) order by i.sort, i.id)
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
      [[SUBMIT_BY, APPROVE_BY, EXEMPT_DAYS]],
    );
    const value = (key: string) => result.rows.find((row) => row.key === key)?.value || null;
    return { submitBy: value(SUBMIT_BY), approveBy: value(APPROVE_BY), exemptDays: parseDays(value(EXEMPT_DAYS)) };
  }

  /** Admin: the whole config at once; approvals must close after the checklists do. */
  async saveDeadlines(deadlines: Deadlines): Promise<Deadlines> {
    const { submitBy, approveBy, exemptDays } = deadlines;
    if (submitBy && approveBy && approveBy <= submitBy) {
      const message = 'Approvals must close after the checklists close.';
      throw new HttpException({ code: ErrorCodes.VALIDATION, message, details: { message: [message] } }, HttpStatus.BAD_REQUEST);
    }
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const days = [...new Set(exemptDays)].sort((a, b) => a - b).join(',');
      for (const [key, value] of [[SUBMIT_BY, submitBy], [APPROVE_BY, approveBy], [EXEMPT_DAYS, days]] as const) {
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
    return this.deadlines();
  }

  createList(name: string, items: string[]): Promise<Checklist[]> {
    return this.edit(async (client) => {
      const id = randomUUID();
      await client.query(
        `insert into lists (id, kind, name, sort)
         select $1, 'day', $2, coalesce(max(sort), 0) + 1 from lists where kind = 'day'`,
        [id, name],
      );
      for (const [index, text] of items.entries()) {
        await client.query('insert into list_items (id, list_id, text, sort) values ($1, $2, $3, $4)', [
          randomUUID(),
          id,
          text,
          index + 1,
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

  private notFound(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.NOT_FOUND, message }, HttpStatus.NOT_FOUND);
  }

  private last(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.LAST_ITEM, message }, HttpStatus.BAD_REQUEST);
  }
}
