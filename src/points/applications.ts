import type { Pool, PoolClient } from 'pg';
import { todayInKolkata } from '../common/dates.js';

/** Points kept while off, so switching it back on does not lose them. */
export type ApplicationRule = { on: boolean; points: number | null };
/** What a rejection gives: the points the rejected day was worth, or `points` (custom). */
export type RejectionRule = { on: boolean; use: 'checklist' | 'custom'; points: number | null };
/** Ways to earn points beside the checklists (points.md, Applications). */
export type Applications = {
  /** The cluster manager, for each salon day they approved; `rejection`: and for each they rejected. */
  approval: ApplicationRule & { rejection: RejectionRule };
  /** Everyone, for reaching their own monthly sales target. */
  target: ApplicationRule;
  /** Each completed deep clean event gives `points`, the default; `custom`: one may be given its own instead when it is created. */
  deepClean: ApplicationRule & { custom: boolean };
  /** Completing all of a contest's tasks, unless the contest has its own points. */
  contests: ApplicationRule;
};
type Newer = 'deepClean' | 'contests';
/** A page from before these rules leaves them out; they then stay as they are. */
export type ApplicationsInput = Omit<Applications, Newer> & Partial<Pick<Applications, Newer>>;

const KEYS = {
  approval: 'points_checklist_approval',
  target: 'points_target_completion',
  deepClean: 'points_deep_clean',
  contests: 'points_contests',
} as const;
/** `since`: the month (YYYY-MM) it was last switched on; earlier months never earn. */
type Stored = ApplicationRule & { since: string | null; rejection?: RejectionRule; custom?: boolean };
const NO_REJECTION: RejectionRule = { on: false, use: 'checklist', points: null };

async function read(client: Pool | PoolClient): Promise<Record<keyof typeof KEYS, Stored>> {
  const result = await client.query<{ key: string; value: string }>('select key, value from settings where key = any($1::text[])', [Object.values(KEYS)]);
  const rule = (key: string): Stored => {
    const row = result.rows.find((each) => each.key === key);
    return row ? (JSON.parse(row.value) as Stored) : { on: false, points: null, since: null };
  };
  return { approval: rule(KEYS.approval), target: rule(KEYS.target), deepClean: rule(KEYS.deepClean), contests: rule(KEYS.contests) };
}

export async function readApplications(client: Pool | PoolClient): Promise<Applications> {
  const { approval, target, deepClean, contests } = await read(client);
  return {
    approval: { on: approval.on, points: approval.points, rejection: approval.rejection ?? NO_REJECTION },
    target: { on: target.on, points: target.points },
    deepClean: { on: deepClean.on, points: deepClean.points, custom: deepClean.custom ?? false },
    contests: { on: contests.on, points: contests.points },
  };
}

/** The contests' default, and the month it was switched on. */
export async function readContestRule(client: Pool | PoolClient): Promise<ApplicationRule & { since: string | null }> {
  const { on, points, since } = (await read(client)).contests;
  return { on, points, since };
}

/** Saves them, and settles the target points at once, so whoever is already there gets them. Call in a transaction. */
export async function saveApplications(client: PoolClient, input: ApplicationsInput): Promise<void> {
  const before = await read(client);
  for (const name of ['approval', 'target', 'deepClean', 'contests'] as const) {
    const rule = input[name];
    if (!rule) continue;
    const { on, points } = rule;
    const rejection = name === 'approval' ? input.approval.rejection : undefined;
    const custom = name === 'deepClean' ? input.deepClean?.custom : undefined;
    const since = !on ? null : before[name].on ? before[name].since : todayInKolkata().slice(0, 7);
    await client.query(
      'insert into settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value',
      [KEYS[name], JSON.stringify({ on, points, since, rejection, custom } satisfies Stored)],
    );
  }
  await settleTargetPoints(client);
}

/** A salon day's final approval: points to the cluster manager who approved it, once. Call with awardChecklistPoints. */
export async function awardApprovalPoints(client: PoolClient, recordId: string): Promise<void> {
  const { approval } = await read(client);
  if (!approval.on || !approval.points) return;
  await client.query(
    `insert into point_awards (id, user_id, salon_id, source, source_id, label, points, earned_on)
     select gen_random_uuid()::text, u.id, r.salon_id, 'approval', r.id, 'Checklist approval', $2::int, r.date
     from records r
     join record_approvals c on c.record_id = r.id and c.level = 'cluster'
     join users u on u.id = c.approved_by and u.active and u.role = 'cluster'
     where r.id = $1
     on conflict on constraint point_awards_once do nothing`,
    [recordId, approval.points],
  );
}

/** The cluster manager's rejection of a salon day, which is final: points to them, once. Call inside its transaction. */
export async function awardRejectionPoints(client: PoolClient, recordId: string): Promise<void> {
  const { approval } = await read(client);
  const rule = approval.rejection;
  if (!approval.on || !rule?.on) return;
  await client.query(
    `insert into point_awards (id, user_id, salon_id, source, source_id, label, points, earned_on)
     select gen_random_uuid()::text, u.id, r.salon_id, 'rejection', r.id, 'Checklist rejection', worth.points, r.date
     from records r
     join record_rejections x on x.record_id = r.id and x.level = 'cluster'
     join users u on u.id = x.rejected_by and u.active and u.role = 'cluster'
     cross join lateral (
       -- What the day would have given each person; a day worth nothing gives nothing.
       select case when $2 = 'custom' then $3::int
                   else (select sum(i.points)::int from record_items i where i.record_id = r.id) end as points
     ) worth
     where r.id = $1 and worth.points > 0
     on conflict on constraint point_awards_once do nothing`,
    [recordId, rule.use, rule.points],
  );
}

/**
 * A deep clean's final approval: its own points, or the default, to every active staff member of the salon
 * and its manager, once each. Nothing while deep clean points are off. Call inside its transaction.
 */
export async function awardDeepCleanPoints(client: PoolClient, deepCleanId: string): Promise<void> {
  const { deepClean } = await read(client);
  if (!deepClean.on) return;
  await client.query(
    `insert into point_awards (id, user_id, salon_id, source, source_id, label, points, earned_on)
     select gen_random_uuid()::text, u.id, d.salon_id, 'deepclean', d.id, 'Deep clean', coalesce(d.points, $2::int), d.date
     from deep_cleans d
     join salons s on s.id = d.salon_id
     join users u on u.active
       and ((u.role = 'staff' and u.salon_id = d.salon_id) or (u.role = 'manager' and u.id = s.manager_id))
     where d.id = $1 and coalesce(d.points, $2::int) > 0
     on conflict on constraint point_awards_once do nothing`,
    [deepCleanId, deepClean.points],
  );
}

/**
 * Brings the sales target points in line with the sales, for this month and the one before (payments may
 * be dated back): whoever reached their target has them, once a month; whoever no longer does (a payment
 * cancelled, a target raised) loses them. After that a month is left as it is.
 *
 * Staff and salon managers are measured as in Sales: the paid payments they recorded at the salon against
 * their role's target. A cluster manager: their salons that have a target, together (no salon on the award).
 * Off: nothing changes.
 */
export async function settleTargetPoints(client: PoolClient): Promise<void> {
  const { target } = await read(client);
  if (!target.on || !target.points) return;
  const today = todayInKolkata();
  const thisMonth = today.slice(0, 7);
  const [year, month] = thisMonth.split('-').map(Number) as [number, number];
  const lastMonth = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
  // A single writer, so two settling at once cannot undo each other.
  await client.query("select pg_advisory_xact_lock(hashtext('target-points'))");
  for (const each of [lastMonth, thisMonth]) {
    if (target.since && each < target.since) continue;
    await client.query(
      `with sold as (
         select salon_id, recorded_by, sum(service + product)::bigint as amount
         from payments
         where status = 'paid' and paid_on >= $1::date and paid_on < ($1::date + interval '1 month')::date
         group by salon_id, recorded_by
       ), clusters as (
         select s.cluster_id as user_id, sum(t.service + t.product)::bigint as target,
                coalesce(sum((select sum(sold.amount) from sold where sold.salon_id = s.id)), 0) as amount
         from salons s join sales_targets t on t.salon_id = s.id and t.month = $1::date
         where not s.archived and s.cluster_id is not null
         group by s.cluster_id
       ), reached as (
         select u.id as user_id, s.id as salon_id, u.role, s.id || ':' || $2::text as source_id
         from salons s
         join users u on u.active
           and ((u.role = 'staff' and u.salon_id = s.id) or (u.role = 'manager' and u.id = s.manager_id))
         join sales_role_targets t on t.salon_id = s.id and t.month = $1::date and t.role = u.role
         join sold on sold.salon_id = s.id and sold.recorded_by = u.id
         where not s.archived and sold.amount >= t.service + t.product
         union all
         select u.id, null, u.role, 'cluster:' || $2::text
         from clusters c join users u on u.id = c.user_id and u.active and u.role = 'cluster'
         where c.amount >= c.target
       ), lost as (
         -- Judged on the sales alone: someone who moved or left keeps what they reached.
         delete from point_awards a
         where a.source = 'target' and (
           (a.source_key in ('staff', 'manager') and a.source_id = a.salon_id || ':' || $2::text and not exists (
             select 1 from sales_role_targets t join sold on sold.salon_id = t.salon_id and sold.recorded_by = a.user_id
             where t.salon_id = a.salon_id and t.month = $1::date and t.role = a.source_key and sold.amount >= t.service + t.product))
           or (a.source_id = 'cluster:' || $2::text and exists (
             select 1 from clusters c where c.user_id = a.user_id and c.amount < c.target)))
       )
       insert into point_awards (id, user_id, salon_id, source, source_id, source_key, label, points, earned_on)
       select gen_random_uuid()::text, r.user_id, r.salon_id, 'target', r.source_id, r.role, 'Sales target reached', $3::int,
              least($4::date, ($1::date + interval '1 month' - interval '1 day')::date)
       from reached r
       where not exists (select 1 from point_awards a where a.source = 'target' and a.source_id = r.source_id and a.user_id = r.user_id)
       on conflict on constraint point_awards_once do nothing`,
      [`${each}-01`, each, target.points, today],
    );
  }
}
