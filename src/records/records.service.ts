import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { Actor } from '../auth/actor.js';
import { ErrorCodes } from '../common/codes.js';
import { addDays, daysBetween, isDate, todayInKolkata } from '../common/dates.js';
import { assertSalonAccess } from '../common/scope.js';
import { PG_POOL } from '../db/tokens.js';

/** not started / in progress: today; missed: an earlier day never submitted. */
export type DayStatus = 'not_started' | 'in_progress' | 'submitted' | 'missed';

export type DaySummary = {
  salonId: string;
  salonName: string;
  date: string;
  status: DayStatus;
  managerName: string | null;
  submittedAt: string | null;
  done: number;
  total: number;
};

export type DayList = {
  id: string;
  name: string;
  /** When its manager submitted this list; it is then locked. */
  submittedAt: string | null;
  submittedByName: string | null;
  items: Array<{ id: string; text: string; checked: boolean }>;
};
export type Day = DaySummary & { submittedByName: string | null; lists: DayList[] };

type DayRow = {
  salon_name: string;
  status: 'open' | 'submitted' | null;
  manager_name: string | null;
  submitted_at: Date | null;
  submitted_by_name: string | null;
  lists: DayList[] | null;
};

/** The longest range one list request may cover. */
export const MAX_RANGE_DAYS = 92;

/**
 * The plain salon checklist (checklist-plan.md): the salon's manager ticks today's items and
 * submits once all are ticked; a submitted day is locked. Cluster managers and admin view.
 * Every request is limited to the caller's salons (BR-01).
 */
@Injectable()
export class RecordsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async listDays(
    actor: Actor,
    chosen: string[] | undefined,
    from?: string,
    to?: string,
    month?: string,
  ): Promise<DaySummary[]> {
    const today = todayInKolkata();
    let start: string;
    let end: string;
    if (month) {
      // One month is one page; days after today are left out.
      if (month > today.slice(0, 7)) throw this.future();
      const first = `${month}-01`;
      const last = addDays(`${addDays(first, 31).slice(0, 7)}-01`, -1);
      start = from ?? first;
      end = to ?? (last < today ? last : today);
      if (start.slice(0, 7) !== month || end.slice(0, 7) !== month) {
        throw this.invalid('from and to must be inside the month.');
      }
    } else {
      end = to ?? today;
      start = from ?? addDays(end, -6);
    }
    for (const value of [start, end]) if (!isDate(value)) throw this.invalid('Use real dates (YYYY-MM-DD).');
    if (end > today) throw this.future();
    if (start > end) throw this.invalid('The start date must not be after the end date.');
    if (daysBetween(start, end) >= MAX_RANGE_DAYS) throw this.invalid(`Choose at most ${MAX_RANGE_DAYS} days.`);
    // Any salon chosen must be in scope (BR-01); none chosen means all of them.
    for (const id of chosen ?? []) assertSalonAccess(actor, id);
    const salonIds = chosen ? [...new Set(chosen)] : actor.salonIds;

    const result = await this.pool.query<{
      salonId: string;
      salonName: string;
      date: string;
      status: 'open' | 'submitted' | null;
      managerName: string | null;
      submittedAt: Date | null;
      done: number;
      total: number;
    }>(
      `select s.id as "salonId", s.name as "salonName", d.day::date::text as date, r.status,
              m.name as "managerName", r.submitted_at as "submittedAt",
              coalesce(c.done, 0) as done, coalesce(c.total, 0) as total
       from salons s
       cross join generate_series($2::date, $3::date, interval '1 day') as d(day)
       left join records r on r.salon_id = s.id and r.date = d.day::date
       left join users m on m.id = r.manager_id
       left join lateral (
         select count(*)::int as total, count(*) filter (where checked)::int as done
         from record_items where record_id = r.id
       ) c on true
       where s.id = any($1::text[])
         and d.day::date >= (s.created_at at time zone 'Asia/Kolkata')::date
       order by d.day desc, s.name, s.id`,
      [salonIds, start, end],
    );
    return result.rows.map((row) => ({
      ...row,
      submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
      status: this.status(row.status, row.date, today),
    }));
  }

  /**
   * One page of salon days, newest first: as many whole days as fit in about `limit` cards for
   * the salons shown (at least one day, at most MAX_RANGE_DAYS). `nextBefore` is the oldest day
   * shown, to ask for the page before it, or null once the salons' first day is reached.
   */
  async pageDays(
    actor: Actor,
    chosen: string[] | undefined,
    limit: number,
    before?: string,
  ): Promise<{ items: DaySummary[]; nextBefore: string | null }> {
    const today = todayInKolkata();
    if (before && !isDate(before)) throw this.invalid('Use a real date (YYYY-MM-DD).');
    if (before && before > addDays(today, 1)) throw this.future();
    for (const id of chosen ?? []) assertSalonAccess(actor, id);
    const salonIds = chosen ? [...new Set(chosen)] : actor.salonIds;
    const first = await this.pool.query<{ first: string | null }>(
      `select min((created_at at time zone 'Asia/Kolkata')::date)::text as first
       from salons where id = any($1::text[])`,
      [salonIds],
    );
    const firstDay = first.rows[0]?.first ?? null;
    const end = before ? addDays(before, -1) : today;
    if (!firstDay || end < firstDay) return { items: [], nextBefore: null };
    const days = Math.min(MAX_RANGE_DAYS, Math.max(1, Math.floor(limit / Math.max(salonIds.length, 1))));
    const proposed = addDays(end, 1 - days);
    const start = proposed > firstDay ? proposed : firstDay;
    const items = await this.listDays(actor, salonIds, start, end);
    return { items, nextBefore: start > firstDay ? start : null };
  }

  async getDay(actor: Actor, salonId: string, date: string): Promise<Day> {
    this.checkDate(date);
    assertSalonAccess(actor, salonId);
    return this.readDay(this.pool, salonId, date);
  }

  /** The salon's manager ticks or unticks one of today's items. */
  async tick(actor: Actor, salonId: string, date: string, itemId: string, checked: boolean): Promise<Day> {
    this.checkFiller(actor, salonId, date);
    return this.inTransaction(async (client) => {
      await this.startDay(client, actor, salonId, date);
      const record = await this.lockDay(client, salonId, date);
      if (record.status === 'submitted') throw this.locked("Today's checklist is already submitted.");
      await this.assertListsOpen(client, record.id, [itemId]);
      const updated = await client.query(
        'update record_items set checked = $3 where record_id = $1 and item_id = $2',
        [record.id, itemId, checked],
      );
      if (updated.rowCount === 0) {
        throw new HttpException(
          { code: ErrorCodes.NOT_FOUND, message: "That item is not on today's checklist. Reload to see the current one." },
          HttpStatus.NOT_FOUND,
        );
      }
      return this.readDay(client, salonId, date);
    });
  }

  /** Several of today's ticks at once (a list's Save); all or none are saved. */
  async tickMany(actor: Actor, salonId: string, date: string, items: Array<{ id: string; checked: boolean }>): Promise<Day> {
    this.checkFiller(actor, salonId, date);
    return this.inTransaction(async (client) => {
      await this.startDay(client, actor, salonId, date);
      const record = await this.lockDay(client, salonId, date);
      if (record.status === 'submitted') throw this.locked("Today's checklist is already submitted.");
      await this.assertListsOpen(client, record.id, items.map((item) => item.id));
      const updated = await client.query(
        `update record_items r set checked = x.checked
         from unnest($2::text[], $3::boolean[]) as x(item_id, checked)
         where r.record_id = $1 and r.item_id = x.item_id`,
        [record.id, items.map((item) => item.id), items.map((item) => item.checked)],
      );
      if (updated.rowCount !== items.length) {
        throw new HttpException(
          { code: ErrorCodes.NOT_FOUND, message: "Some items are not on today's checklist. Reload to see the current one." },
          HttpStatus.NOT_FOUND,
        );
      }
      return this.readDay(client, salonId, date);
    });
  }

  /**
   * Submits one list: its ticks (if sent) are saved first, then every item of it must be ticked.
   * The list is then locked; when it is the day's last open list, the day is submitted too.
   */
  async submitList(
    actor: Actor,
    salonId: string,
    date: string,
    listId: string,
    items: Array<{ id: string; checked: boolean }> = [],
  ): Promise<Day> {
    this.checkFiller(actor, salonId, date);
    return this.inTransaction(async (client) => {
      await this.startDay(client, actor, salonId, date);
      const record = await this.lockDay(client, salonId, date);
      if (record.status === 'submitted') throw this.locked("Today's checklist is already submitted.");
      const list = await client.query<{ missing: number; total: number; submitted: boolean }>(
        `select count(*) filter (where not checked)::int as missing, count(*)::int as total,
                exists (select 1 from record_list_submissions where record_id = $1 and list_id = $2) as submitted
         from record_items where record_id = $1 and list_id = $2`,
        [record.id, listId],
      );
      if (list.rows[0]!.total === 0) {
        throw new HttpException(
          { code: ErrorCodes.NOT_FOUND, message: "That list is not on today's checklist. Reload to see the current one." },
          HttpStatus.NOT_FOUND,
        );
      }
      if (list.rows[0]!.submitted) throw this.locked('This list is already submitted.');
      if (items.length > 0) {
        const saved = await client.query(
          `update record_items r set checked = x.checked
           from unnest($3::text[], $4::boolean[]) as x(item_id, checked)
           where r.record_id = $1 and r.list_id = $2 and r.item_id = x.item_id`,
          [record.id, listId, items.map((item) => item.id), items.map((item) => item.checked)],
        );
        if (saved.rowCount !== items.length) {
          throw new HttpException(
            { code: ErrorCodes.NOT_FOUND, message: 'Some items are not on this list. Reload to see the current one.' },
            HttpStatus.NOT_FOUND,
          );
        }
      }
      const left = await client.query<{ missing: number }>(
        'select count(*) filter (where not checked)::int as missing from record_items where record_id = $1 and list_id = $2',
        [record.id, listId],
      );
      const { missing } = left.rows[0]!;
      if (missing > 0) {
        throw new HttpException(
          { code: ErrorCodes.CHECKLIST_INCOMPLETE, message: `Tick every item first (${missing} left).`, details: { missing } },
          HttpStatus.CONFLICT,
        );
      }
      await client.query(
        'insert into record_list_submissions (record_id, list_id, submitted_by) values ($1, $2, $3)',
        [record.id, listId, actor.id],
      );
      // The last list submits the day.
      await client.query(
        `update records set status = 'submitted', submitted_at = now(), submitted_by = $2
         where id = $1
           and not exists (
             select 1 from (select distinct list_id from record_items where record_id = $1) l
             where not exists (
               select 1 from record_list_submissions s where s.record_id = $1 and s.list_id = l.list_id
             )
           )`,
        [record.id, actor.id],
      );
      return this.readDay(client, salonId, date);
    });
  }

  /** Items of a submitted list cannot change. */
  private async assertListsOpen(client: PoolClient, recordId: string, itemIds: string[]): Promise<void> {
    const closed = await client.query(
      `select 1 from record_items i
       join record_list_submissions s on s.record_id = i.record_id and s.list_id = i.list_id
       where i.record_id = $1 and i.item_id = any($2::text[]) limit 1`,
      [recordId, itemIds],
    );
    if (closed.rowCount) throw this.locked('That list is already submitted.');
  }

  /** Makes today's record with a copy of the current items, once (BR-05, BR-16). */
  private async startDay(client: PoolClient, actor: Actor, salonId: string, date: string): Promise<void> {
    const id = randomUUID();
    const made = await client.query(
      `insert into records (id, salon_id, date, manager_id) values ($1, $2, $3, $4)
       on conflict (salon_id, date) do nothing`,
      [id, salonId, date, actor.id],
    );
    if (made.rowCount === 0) return;
    await client.query(
      `insert into record_items (record_id, item_id, list_id, list_name, list_sort, text, sort)
       select $1, i.id, l.id, l.name, l.sort, i.text, i.sort
       from list_items i join lists l on l.id = i.list_id
       where l.kind = 'day'`,
      [id],
    );
  }

  private async lockDay(client: PoolClient, salonId: string, date: string): Promise<{ id: string; status: string }> {
    const result = await client.query<{ id: string; status: string }>(
      'select id, status from records where salon_id = $1 and date = $2 for update',
      [salonId, date],
    );
    return result.rows[0]!;
  }

  /**
   * One salon day. Before it starts, today shows the current lists, all unticked; an earlier
   * day that never started has no items.
   */
  private async readDay(client: Pool | PoolClient, salonId: string, date: string): Promise<Day> {
    const result = await client.query<DayRow>(
      `select s.name as salon_name, r.status, m.name as manager_name, r.submitted_at,
              b.name as submitted_by_name,
              case when r.id is not null then (
                select json_agg(json_build_object('id', x.list_id, 'name', x.list_name, 'items', x.items,
                                                  'submittedAt', ls.submitted_at, 'submittedByName', lb.name)
                                order by x.list_sort, x.list_id)
                from (
                  select list_id, list_name, list_sort,
                         json_agg(json_build_object('id', item_id, 'text', text, 'checked', checked)
                                  order by sort, item_id) as items
                  from record_items where record_id = r.id
                  group by list_id, list_name, list_sort
                ) x
                left join record_list_submissions ls on ls.record_id = r.id and ls.list_id = x.list_id
                left join users lb on lb.id = ls.submitted_by
              ) when $2::date = $3::date then (
                select json_agg(json_build_object('id', l.id, 'name', l.name, 'submittedAt', null,
                                                  'submittedByName', null, 'items', (
                         select coalesce(json_agg(json_build_object('id', i.id, 'text', i.text, 'checked', false)
                                                  order by i.sort, i.id), '[]')
                         from list_items i where i.list_id = l.id
                       )) order by l.sort, l.id)
                from lists l where l.kind = 'day'
              ) end as lists
       from salons s
       left join records r on r.salon_id = s.id and r.date = $2::date
       left join users m on m.id = r.manager_id
       left join users b on b.id = r.submitted_by
       where s.id = $1`,
      [salonId, date, todayInKolkata()],
    );
    const row = result.rows[0];
    if (!row) throw new HttpException({ code: ErrorCodes.NOT_FOUND, message: 'That salon no longer exists.' }, HttpStatus.NOT_FOUND);
    const lists = row.lists ?? [];
    const items = lists.flatMap((list) => list.items);
    return {
      salonId,
      salonName: row.salon_name,
      date,
      status: this.status(row.status, date, todayInKolkata()),
      managerName: row.manager_name,
      submittedAt: row.submitted_at ? row.submitted_at.toISOString() : null,
      submittedByName: row.submitted_by_name,
      done: row.status ? items.filter((item) => item.checked).length : 0,
      total: row.status ? items.length : 0,
      lists,
    };
  }

  private status(stored: 'open' | 'submitted' | null, date: string, today: string): DayStatus {
    if (stored === 'submitted') return 'submitted';
    if (date < today) return 'missed';
    return stored === 'open' ? 'in_progress' : 'not_started';
  }

  /** Only the salon's own manager, only today. */
  private checkFiller(actor: Actor, salonId: string, date: string): void {
    this.checkDate(date);
    if (actor.role !== 'manager') {
      throw new HttpException(
        { code: ErrorCodes.FORBIDDEN, message: "Only the salon's manager fills in its checklist." },
        HttpStatus.FORBIDDEN,
      );
    }
    assertSalonAccess(actor, salonId);
    if (date !== todayInKolkata()) throw this.locked("Only today's checklist can be changed.");
  }

  private checkDate(date: string): void {
    if (!isDate(date)) throw this.invalid('Use a real date (YYYY-MM-DD).');
    if (date > todayInKolkata()) throw this.future();
  }

  private async inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const result = await work(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  private invalid(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.VALIDATION, message, details: { message: [message] } }, HttpStatus.BAD_REQUEST);
  }

  private future(): HttpException {
    return new HttpException({ code: ErrorCodes.FUTURE_DATE, message: 'That day has not come yet.' }, HttpStatus.BAD_REQUEST);
  }

  private locked(message: string): HttpException {
    return new HttpException({ code: ErrorCodes.RECORD_LOCKED, message }, HttpStatus.CONFLICT);
  }
}
