import type { PoolClient } from 'pg';
import { readContestRule } from './applications.js';

/**
 * Gives a contest's points to everyone whose contest was verified, once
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
       select cp.user_id, cp.salon_id, (select max(e.date) from contest_entries e where e.contest_id = c.id and e.user_id = cp.user_id and e.status = 'verified') as last
       from contest_participants cp
       where cp.contest_id = c.id and cp.state = 'verified' and cp.removed_at is null
     ) p
     join users u on u.id = p.user_id and u.active and u.role in ('staff', 'manager')
     where c.id = $1 and p.last is not null and coalesce(c.points, $2::int) > 0
       and (c.points is not null or $3::text is null or to_char(p.last, 'YYYY-MM') >= $3::text)
     on conflict on constraint point_awards_once do nothing`,
    [contestId, rule.on ? rule.points : null, rule.since],
  );
}
