import type { PoolClient } from 'pg';
import { readContestRule } from './applications.js';

/**
 * Gives a contest's points to everyone whose verified work has reached the target, once for each period
 * (docs/contests.md): its own points, or the default. Safe to run again: who already has them gets no more.
 * The default gives nothing while off, nor for months before it was switched on. Call with the contest row locked.
 */
export async function awardContestPoints(client: PoolClient, contestId: string): Promise<void> {
  const rule = await readContestRule(client);
  await client.query(
    `insert into point_awards (id, user_id, salon_id, source, source_id, source_key, label, points, earned_on)
     select gen_random_uuid()::text, p.user_id, p.salon_id, 'contest', c.id, p.key,
            c.title || case when c.period = 'week' then ' · week of ' || to_char(p.key::date, 'FMDD Mon') else ' · whole contest' end,
            coalesce(c.points, $2::int), p.last
     from contests c
     cross join lateral (
       select e.user_id, (array_agg(e.salon_id order by e.date desc, e.id))[1] as salon_id, k.key, sum(e.qty) as qty, max(e.date) as last
       from contest_entries e
       cross join lateral (
         select case when c.period = 'week' then to_char(date_trunc('week', e.date::timestamp), 'YYYY-MM-DD') else 'all' end as key
       ) k
       where e.contest_id = c.id and e.status = 'verified'
       group by e.user_id, k.key
     ) p
     join users u on u.id = p.user_id and u.active and u.role in ('staff', 'manager')
     where c.id = $1 and p.qty >= c.target_qty and coalesce(c.points, $2::int) > 0
       and (c.points is not null or $3::text is null or to_char(p.last, 'YYYY-MM') >= $3::text)
     on conflict on constraint point_awards_once do nothing`,
    [contestId, rule.on ? rule.points : null, rule.since],
  );
}
