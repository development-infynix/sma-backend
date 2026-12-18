import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { Actor } from '../auth/actor.js';
import { ErrorCodes } from '../common/codes.js';
import { todayInKolkata } from '../common/dates.js';
import { PG_POOL } from '../db/tokens.js';
import { readApplications, saveApplications, type Applications, type ApplicationsInput } from './applications.js';

export type PointAward = {
  id: string;
  source: string;
  label: string;
  points: number;
  earnedOn: string;
  salonName: string | null;
};

export type PointsMonth = { month: string; total: number; awards: PointAward[] };

/** One person's awards, 100 at a time: every month, or one. `total` counts them all, not the page. */
export type PointsHistory = { total: number; awards: PointAward[]; hasMore: boolean };

/** A month of points at the reader's salons, for the People tab's figures and charts. */
export type PointsInsights = {
  month: string;
  total: number;
  /** The month before: all of it, or up to the same day while `month` is still running. */
  previousTotal: number;
  /** People who earned any, out of everyone who works there or earned there that month. */
  earning: number;
  people: number;
  /** Days with points only, oldest first. */
  days: Array<{ date: string; points: number }>;
  /** Every salon of the reader's, most points first. */
  salons: Array<{ id: string; name: string; points: number }>;
  /** What gave them (a checklist, later a contest), most first. */
  sources: Array<{ source: string; label: string; points: number }>;
  /** The five with the most points. */
  top: Array<{ id: string; name: string; role: string; points: number }>;
};

/** What gives points, as admin has it set now: each checklist and its items' points, and the applications. */
export type PointsRules = {
  applications: Applications;
  checklists: Array<{ id: string; name: string; points: number | null; items: Array<{ id: string; text: string; points: number | null }> }>;
};

/**
 * A salon day's final approval: each of its lists gives the sum of its items' points to every
 * active staff member of the salon and to its manager, once (points.md). The points are the ones the
 * day started with. Call inside the approval's transaction.
 */
export async function awardChecklistPoints(client: PoolClient, recordId: string): Promise<void> {
  await client.query(
    `insert into point_awards (id, user_id, salon_id, source, source_id, source_key, label, points, earned_on)
     select gen_random_uuid()::text, u.id, r.salon_id, 'checklist', r.id, l.list_id, l.list_name, l.points, r.date
     from records r
     join salons s on s.id = r.salon_id
     join (
       select list_id, max(list_name) as list_name, sum(points)::int as points
       from record_items where record_id = $1 group by list_id
     ) l on l.points > 0
     join users u on u.active
       and ((u.role = 'staff' and u.salon_id = r.salon_id) or (u.role = 'manager' and u.id = s.manager_id))
     where r.id = $1
     on conflict on constraint point_awards_once do nothing`,
    [recordId],
  );
}

/** An award's month; $2 is its first day. */
const IN_MONTH = `a.earned_on >= $2::date and a.earned_on < ($2::date + interval '1 month')::date`;
const AWARDS = `select a.id, a.source, a.label, a.points, to_char(a.earned_on, 'YYYY-MM-DD') as "earnedOn", s.name as "salonName"
  from point_awards a left join salons s on s.id = a.salon_id`;
const NEWEST = 'order by a.earned_on desc, a.created_at desc, a.label, a.id';
const HISTORY_PAGE = 100;

/** The points ledger (points.md): every module writes awards; this reads them. */
@Injectable()
export class PointsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** The caller's points in a month (YYYY-MM, default this one): the total and each award, newest first. */
  async mine(actor: Actor, monthParam?: string): Promise<PointsMonth> {
    const month = monthParam ?? todayInKolkata().slice(0, 7);
    const awards = await this.pool.query<PointAward>(`${AWARDS} where a.user_id = $1 and ${IN_MONTH} ${NEWEST}`, [actor.id, `${month}-01`]);
    return { month, total: awards.rows.reduce((sum, award) => sum + award.points, 0), awards: awards.rows };
  }

  /** The month at the reader's salons (BR-01), added up from the ledger. */
  async insights(actor: Actor, monthParam?: string): Promise<PointsInsights> {
    const today = todayInKolkata();
    const month = monthParam ?? today.slice(0, 7);
    // $3: awards with no salon (a cluster manager's sales target) are read by admin and by whose they are.
    const params = [actor.salonIds, `${month}-01`, actor.role === 'admin' ? null : actor.id];
    const mayRead = `(a.salon_id = any($1::text[]) or (a.salon_id is null and ($3::text is null or a.user_id = $3)))`;
    const here = `${mayRead} and ${IN_MONTH}`;
    const [previous, people, days, salons, sources, top] = await Promise.all([
      // A running month is compared with the same number of days of the one before.
      this.pool.query<{ points: number }>(
        `select coalesce(sum(a.points), 0)::int as points from point_awards a
         where ${mayRead}
           and a.earned_on >= ($2::date - interval '1 month')::date and a.earned_on < $2::date
           and ($4::int is null or extract(day from a.earned_on) <= $4::int)`,
        [...params, month === today.slice(0, 7) ? Number(today.slice(8)) : null],
      ),
      this.pool.query<{ earning: number; people: number }>(
        `with earned as (select distinct a.user_id from point_awards a where ${here}),
         works as (
           select u.id as user_id from users u
           join salons s on s.id = any($1::text[])
             and ((u.role = 'staff' and u.salon_id = s.id) or (u.role = 'manager' and s.manager_id = u.id))
           where u.active
         )
         select (select count(*) from earned)::int as earning,
                (select count(*) from (select user_id from earned union select user_id from works) each)::int as people`,
        params,
      ),
      this.pool.query<PointsInsights['days'][number]>(
        `select to_char(a.earned_on, 'YYYY-MM-DD') as date, sum(a.points)::int as points
         from point_awards a where ${here} group by a.earned_on order by a.earned_on`,
        params,
      ),
      this.pool.query<PointsInsights['salons'][number]>(
        `select s.id, s.name, coalesce(sum(a.points), 0)::int as points
         from salons s left join point_awards a on a.salon_id = s.id and ${IN_MONTH}
         where s.id = any($1::text[])
         group by s.id order by points desc, s.name, s.id`,
        params.slice(0, 2),
      ),
      this.pool.query<PointsInsights['sources'][number]>(
        `select a.source, a.label, sum(a.points)::int as points
         from point_awards a where ${here} group by a.source, a.label order by points desc, a.label`,
        params,
      ),
      this.pool.query<PointsInsights['top'][number]>(
        `select u.id, u.name, u.role, sum(a.points)::int as points
         from point_awards a join users u on u.id = a.user_id
         where ${here} group by u.id order by points desc, u.name, u.id limit 5`,
        params,
      ),
    ]);
    return {
      month,
      total: days.rows.reduce((sum, day) => sum + day.points, 0),
      previousTotal: previous.rows[0]!.points,
      ...people.rows[0]!,
      days: days.rows,
      salons: salons.rows,
      sources: sources.rows,
      top: top.rows,
    };
  }

  /**
   * One person's awards (Settings, the user drawer's Points tab), newest first. Admin reads anyone's;
   * cluster and salon managers those of people who work, or earned, at their salons, and only there.
   */
  async history(actor: Actor, userId: string, month: string | null, page: number): Promise<PointsHistory> {
    const salonIds = actor.role === 'admin' ? null : actor.salonIds;
    const known = await this.pool.query(
      `select 1 from users u where u.id = $1 and ($2::text[] is null
         or (u.role = 'staff' and u.salon_id = any($2::text[]))
         or exists (select 1 from salons s where s.manager_id = u.id and s.id = any($2::text[]))
         or exists (select 1 from point_awards a where a.user_id = u.id and a.salon_id = any($2::text[])))`,
      [userId, salonIds],
    );
    if (!known.rowCount) {
      throw new HttpException({ code: ErrorCodes.OUT_OF_SCOPE, message: 'This person is outside your scope.' }, HttpStatus.FORBIDDEN);
    }
    const where = `a.user_id = $1 and ($2::text[] is null or a.salon_id = any($2::text[]))
      and ($3::date is null or (a.earned_on >= $3::date and a.earned_on < ($3::date + interval '1 month')::date))`;
    const params = [userId, salonIds, month ? `${month}-01` : null];
    const [sum, awards] = await Promise.all([
      this.pool.query<{ total: number }>(`select coalesce(sum(a.points), 0)::int as total from point_awards a where ${where}`, params),
      this.pool.query<PointAward>(
        `${AWARDS} where ${where} ${NEWEST} limit ${HISTORY_PAGE + 1} offset $4`,
        [...params, (page - 1) * HISTORY_PAGE],
      ),
    ]);
    return { total: sum.rows[0]!.total, awards: awards.rows.slice(0, HISTORY_PAGE), hasMore: awards.rows.length > HISTORY_PAGE };
  }

  /** How points are earned, as set now. */
  async rules(): Promise<PointsRules> {
    const result = await this.pool.query<PointsRules['checklists'][number]>(
      `select l.id, l.name, sum(i.points)::int as points,
              json_agg(json_build_object('id', i.id, 'text', i.text, 'points', i.points) order by i.sort, i.id) as items
       from lists l join list_items i on i.list_id = l.id
       where l.kind = 'day'
       group by l.id
       order by l.sort, l.id`,
    );
    return { checklists: result.rows, applications: await readApplications(this.pool) };
  }

  async saveApplications(input: ApplicationsInput): Promise<Applications> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await saveApplications(client, input);
      const saved = await readApplications(client);
      await client.query('commit');
      return saved;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }
}
