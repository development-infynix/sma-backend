import type { Pool, PoolClient } from 'pg';
import type { Actor } from '../auth/actor.js';
import { todayInKolkata } from '../common/dates.js';

/** Points to stars (points.md): `points` make one star (null: no stars are given); `hike.stars` stars, a hike. */
export type StarRule = { points: number | null; hike: { on: boolean; stars: number | null } };
export type StarPerson = {
  id: string;
  name: string;
  role: string;
  salonName: string | null;
  /** Points towards the next star: earned, less what their stars took. */
  progress: number;
  stars: number;
  /** The latest ten, newest first; `points` is what that star took. */
  recent: Array<{ number: number; points: number; earnedOn: string }>;
};
export type StarsView = { rule: StarRule; people: StarPerson[] };

const KEY = 'points_stars';

export async function readStarRule(client: Pool | PoolClient): Promise<StarRule> {
  const result = await client.query<{ value: string }>('select value from settings where key = $1', [KEY]);
  return result.rows[0] ? (JSON.parse(result.rows[0].value) as StarRule) : { points: null, hike: { on: false, stars: null } };
}

/** Saves the rule and gives the stars people now have the points for. Stars already given stay. Call in a transaction. */
export async function saveStarRule(client: PoolClient, { points, hike }: StarRule): Promise<void> {
  await client.query(
    'insert into settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value',
    [KEY, JSON.stringify({ points, hike: { on: hike.on, stars: hike.stars } } satisfies StarRule)],
  );
  await settleStars(client);
}

/**
 * Gives each star whose points are earned, at the points a star takes now. A star keeps what it took, so
 * changing the rule only changes the next ones; and it stays if points are taken back later (the next
 * star then takes that much longer).
 */
export async function settleStars(client: PoolClient): Promise<void> {
  const { points } = await readStarRule(client);
  if (!points) return;
  // A single writer, so the same points never give two stars.
  await client.query("select pg_advisory_xact_lock(hashtext('point-stars'))");
  await client.query(
    `insert into point_stars (user_id, number, points, earned_on)
     select u.id, had.stars + n, $1::int, $2::date
     from users u
     cross join lateral (
       select count(*)::int as stars, coalesce(sum(s.points), 0) as took from point_stars s where s.user_id = u.id
     ) had
     cross join lateral (select coalesce(sum(a.points), 0) as earned from point_awards a where a.user_id = u.id) got
     cross join lateral generate_series(1, ((got.earned - had.took) / $1::int)::int) n
     where u.active and u.role in ('staff', 'manager', 'cluster') and got.earned - had.took >= $1::int`,
    [points, todayInKolkata()],
  );
}

/** Everyone who earns (admin), the people of the reader's salons and themselves (managers), or only themselves (staff). `q`: only those whose name or salon has it. */
export async function readStars(client: Pool | PoolClient, actor: Actor, q?: string): Promise<StarsView> {
  const salonIds = actor.role === 'admin' ? null : actor.role === 'staff' ? [] : actor.salonIds;
  const search = q?.trim() ? `%${q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const [rule, people] = await Promise.all([
    readStarRule(client),
    client.query<StarPerson>(
      `select u.id, u.name, u.role, w.name as "salonName",
              greatest((select coalesce(sum(a.points), 0) from point_awards a where a.user_id = u.id) - had.took, 0)::int as progress,
              had.stars, had.recent
       from users u
       left join lateral (
         select s.id, s.name from salons s
         where (u.role = 'staff' and s.id = u.salon_id) or (u.role = 'manager' and s.manager_id = u.id)
         order by s.archived, s.name limit 1
       ) w on true
       cross join lateral (
         select count(*)::int as stars, coalesce(sum(s.points), 0) as took,
                coalesce(json_agg(json_build_object('number', s.number, 'points', s.points, 'earnedOn', to_char(s.earned_on, 'YYYY-MM-DD'))
                  order by s.number desc) filter (where s.number > s.last - 10), '[]') as recent
         from (select p.*, max(p.number) over () as last from point_stars p where p.user_id = u.id) s
       ) had
       where u.active and u.role in ('staff', 'manager', 'cluster')
         and ($1::text[] is null or u.id = $2 or (u.role <> 'cluster' and w.id = any($1::text[])))
         and ($3::text is null or u.name ilike $3 or w.name ilike $3)
       order by had.stars desc, progress desc, u.name, u.id`,
      [salonIds, actor.id, search],
    ),
  ]);
  return { rule, people: people.rows };
}
