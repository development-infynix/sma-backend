import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { Actor } from '../auth/actor.js';
import { ErrorCodes } from '../common/codes.js';
import { todayInKolkata } from '../common/dates.js';
import { PG_POOL } from '../db/tokens.js';

export type PointAward = {
  id: string;
  source: string;
  label: string;
  points: number;
  earnedOn: string;
  salonName: string | null;
};

export type PointsMonth = { month: string; total: number; awards: PointAward[] };

/** Someone who earns points, with what they earned in the month at the reader's salons (0: nothing yet). */
export type PointsPerson = { id: string; name: string; role: string; salonNames: string[]; points: number; awards: number };
export type PointsPeople = {
  month: string;
  total: number;
  /** Most points first. */
  people: PointsPerson[];
  /** Points given at each of the reader's salons, most first. */
  salons: Array<{ id: string; name: string; points: number }>;
};
export type PointsPersonMonth = PointsMonth & { person: PointsPerson };

/** What gives points: each checklist and its items' points, as admin has them set now. */
export type PointsRules = {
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

const thisMonth = () => todayInKolkata().slice(0, 7);
/** An award's month; $2 is its first day. */
const IN_MONTH = `earned_on >= $2::date and earned_on < ($2::date + interval '1 month')::date`;

/** The points ledger (points.md): every module writes awards; this reads them. */
@Injectable()
export class PointsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** The caller's points in a month (YYYY-MM, default this one): the total and each award, newest first. */
  async mine(actor: Actor, monthParam?: string): Promise<PointsMonth> {
    return this.ledger(actor.id, monthParam ?? thisMonth());
  }

  /**
   * Everyone who earns points at the reader's salons (BR-01): their staff and managers, and anyone else
   * who earned there that month (someone since moved or deactivated), most points first.
   */
  async people(actor: Actor, monthParam?: string): Promise<PointsPeople> {
    const month = monthParam ?? thisMonth();
    const params = [actor.salonIds, `${month}-01`];
    const [people, salons] = await Promise.all([
      this.pool.query<PointsPerson>(
        `with earned as (
           select user_id, sum(points)::int as points, count(*)::int as awards
           from point_awards where salon_id = any($1::text[]) and ${IN_MONTH} group by user_id
         ), works as (
           select u.id as user_id, array_agg(s.name order by s.name) as names
           from users u
           join salons s on s.id = any($1::text[])
             and ((u.role = 'staff' and u.salon_id = s.id) or (u.role = 'manager' and s.manager_id = u.id))
           where u.active
           group by u.id
         )
         select u.id, u.name, u.role, coalesce(w.names, '{}') as "salonNames",
                coalesce(e.points, 0) as points, coalesce(e.awards, 0) as awards
         from users u
         left join earned e on e.user_id = u.id
         left join works w on w.user_id = u.id
         where e.user_id is not null or w.user_id is not null
         order by points desc, u.name, u.id`,
        params,
      ),
      this.pool.query<{ id: string; name: string; points: number }>(
        `select s.id, s.name, coalesce(sum(a.points), 0)::int as points
         from salons s left join point_awards a on a.salon_id = s.id and ${IN_MONTH}
         where s.id = any($1::text[])
         group by s.id order by points desc, s.name, s.id`,
        params,
      ),
    ]);
    return { month, total: people.rows.reduce((sum, person) => sum + person.points, 0), people: people.rows, salons: salons.rows };
  }

  /** One of those people's awards in the month, at the reader's salons only. */
  async person(actor: Actor, userId: string, monthParam?: string): Promise<PointsPersonMonth> {
    const { month, people } = await this.people(actor, monthParam);
    const person = people.find((each) => each.id === userId);
    if (!person) {
      throw new HttpException({ code: ErrorCodes.OUT_OF_SCOPE, message: 'This person is outside your scope.' }, HttpStatus.FORBIDDEN);
    }
    return { person, ...(await this.ledger(userId, month, actor.salonIds)) };
  }

  /** How points are earned, read live from the modules that give them (checklists for now). */
  async rules(): Promise<PointsRules> {
    const result = await this.pool.query<PointsRules['checklists'][number]>(
      `select l.id, l.name, sum(i.points)::int as points,
              json_agg(json_build_object('id', i.id, 'text', i.text, 'points', i.points) order by i.sort, i.id) as items
       from lists l join list_items i on i.list_id = l.id
       where l.kind = 'day'
       group by l.id
       order by l.sort, l.id`,
    );
    return { checklists: result.rows };
  }

  /** A person's awards in a month, newest first; only those at `salonIds` when given. */
  private async ledger(userId: string, month: string, salonIds: string[] | null = null): Promise<PointsMonth> {
    const result = await this.pool.query<PointAward>(
      `select a.id, a.source, a.label, a.points, to_char(a.earned_on, 'YYYY-MM-DD') as "earnedOn", s.name as "salonName"
       from point_awards a left join salons s on s.id = a.salon_id
       where a.user_id = $1 and ${IN_MONTH} and ($3::text[] is null or a.salon_id = any($3::text[]))
       order by a.earned_on desc, a.created_at desc, a.label`,
      [userId, `${month}-01`, salonIds],
    );
    return { month, total: result.rows.reduce((sum, award) => sum + award.points, 0), awards: result.rows };
  }
}
