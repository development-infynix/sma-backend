import { Inject, Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { Actor } from '../auth/actor.js';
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

/** The points ledger (points.md): every module writes awards; this reads them. */
@Injectable()
export class PointsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** The caller's points in a month (YYYY-MM, default this one): the total and each award, newest first. */
  async mine(actor: Actor, monthParam?: string): Promise<PointsMonth> {
    const month = monthParam ?? todayInKolkata().slice(0, 7);
    const result = await this.pool.query<PointAward & { earnedOn: string }>(
      `select a.id, a.source, a.label, a.points, to_char(a.earned_on, 'YYYY-MM-DD') as "earnedOn", s.name as "salonName"
       from point_awards a left join salons s on s.id = a.salon_id
       where a.user_id = $1 and a.earned_on >= $2::date and a.earned_on < ($2::date + interval '1 month')::date
       order by a.earned_on desc, a.created_at desc, a.label`,
      [actor.id, `${month}-01`],
    );
    return { month, total: result.rows.reduce((sum, award) => sum + award.points, 0), awards: result.rows };
  }
}
