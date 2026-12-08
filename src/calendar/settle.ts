import type { Pool, PoolClient } from 'pg';

/**
 * A task's status as it stands now (calendar-module.md §2.3), worked out on read: a hold whose date
 * has passed is back to its previous status, and an open task past its deadline is failed. The
 * same rules `settleTasks` writes down, so a read and the job can never disagree.
 */
export const EFFECTIVE_STATUS = `case
    when e.type <> 'task' then e.status
    when (case when e.status = 'on_hold' and e.hold_until <= now() then e.previous_status else e.status end)
           in ('assigned', 'in_progress') and e.ends_at < now() then 'failed'
    when e.status = 'on_hold' and e.hold_until <= now() then e.previous_status
    else e.status
  end`;

/**
 * Writes down what time has done (D6, D8): holds whose date has passed return to their previous
 * status, and open tasks past their deadline become `failed`, each with a log entry by the system
 * (actor null) stamped when it actually happened. One statement, set-based.
 *
 * With an id it settles that one task, waiting for its lock (an action is about to act on it).
 * Without one it settles every task due, skipping rows someone else holds (the background job).
 */
export async function settleTasks(db: Pool | PoolClient, id: string | null): Promise<number> {
  const result = await db.query<{ settled: number }>(
    `with due as (
       select e.id, e.status as from_status, e.hold_until, e.ends_at,
              case when e.status = 'on_hold' then e.previous_status else e.status end as mid
       from calendar_events e
       where e.type = 'task'
         and ($1::text is null or e.id = $1)
         and ((e.status = 'on_hold' and e.hold_until <= now())
              or (e.status in ('assigned', 'in_progress') and e.ends_at < now()))
       for update ${id === null ? 'skip locked' : ''}
     ),
     moved as (
       update calendar_events e
       set status = case when d.mid in ('assigned', 'in_progress') and e.ends_at < now() then 'failed' else d.mid end,
           previous_status = case when d.from_status = 'on_hold' then null else e.previous_status end,
           hold_until = null,
           hold_reason = case when d.from_status = 'on_hold' then null else e.hold_reason end,
           updated_at = now()
       from due d
       where e.id = d.id
       returning e.id, d.from_status, d.mid, e.status as to_status, d.hold_until, d.ends_at
     ),
     logged as (
       insert into calendar_event_log (event_id, actor_id, action, from_status, to_status, created_at)
       select id, null, 'hold_ended', from_status, mid, hold_until from moved where from_status = 'on_hold'
       union all
       select id, null, 'failed', mid, to_status, greatest(ends_at, coalesce(hold_until, ends_at))
       from moved where to_status = 'failed'
       returning 1
     )
     select (select count(*)::int from moved) as settled, (select count(*) from logged) as logged`,
    [id],
  );
  return result.rows[0]?.settled ?? 0;
}
