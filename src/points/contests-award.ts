import type { PoolClient } from 'pg';
import { readContestRule } from './applications.js';

/**
 * Gives a contest's points to everyone who completed all its tasks, verified, once
 * (docs/contests.md): its own points, or the default. Safe to run again: who already has them gets no more.
 * The default gives nothing while off, nor for months before it was switched on. Call with the contest row locked.
 */
export async function awardContestPoints(client: PoolClient, contestId: string): Promise<void> {
  const rule = await readContestRule(client);
  await client.query(
    `insert into point_awards (id, user_id, salon_id, source, source_id, source_key, label, points, earned_on)
     select gen_random_uuid()::text, p.user_id, p.salon_id, 'contest', c.id, 'all', c.title,
            coalesce(c.points, $2::int), p.last
     from contests c
     cross join lateral (
       select e.user_id, (array_agg(e.salon_id order by e.date desc, e.id))[1] as salon_id, count(*) as done, max(e.date) as last
       from contest_entries e
       join contest_participants cp on cp.contest_id = e.contest_id and cp.user_id = e.user_id and cp.removed_at is null
       where e.contest_id = c.id and e.status = 'verified'
       group by e.user_id
     ) p
     join users u on u.id = p.user_id and u.active and u.role in ('staff', 'manager')
     where c.id = $1 and p.done >= (select count(*) from contest_tasks t where t.contest_id = c.id) and coalesce(c.points, $2::int) > 0
       and (c.points is not null or $3::text is null or to_char(p.last, 'YYYY-MM') >= $3::text)
     on conflict on constraint point_awards_once do nothing`,
    [contestId, rule.on ? rule.points : null, rule.since],
  );
}
