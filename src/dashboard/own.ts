import type { CalendarEvent } from '../calendar/calendar.service.js';
import { EFFECTIVE_STATUS } from '../calendar/settle.js';
import { DISABLE_LATE_SUBMISSION, DUE_TIME } from '../reports/reports.service.js';

/** What a salon manager's and a staff member's dashboard both say about the reader's own day: SQL where $1 is the reader. */

/** How far ahead tasks, meetings and leaves are shown, today included. */
export const AHEAD_DAYS = 7;
export const NOTICES = 3;

export type Own = {
  report: {
    submittedAt: string;
    chain: Array<{ level: 'manager' | 'cluster' | 'admin'; skipped: boolean; approvedAt: string | null }>;
  } | null;
  dueTime: string | null;
  lateClosed: boolean;
  toAnswer: number;
  failed: number;
};

/** The tasks they gave or were given; `OWN_COLUMNS` counts them. */
export const OWN_TASKS = `mine as (
  select e.created_by, e.extension_until, ${EFFECTIVE_STATUS} as status from calendar_events e
  where e.type = 'task' and (e.created_by = $1 or e.assignee_id = $1)
)`;

/** `today`: the parameter that holds today, such as `$2`. */
export const ownColumns = (today: string) => `
  (select json_build_object('submittedAt', r.submitted_at, 'chain', coalesce((
      select json_agg(json_build_object('level', x.level, 'skipped', x.skipped, 'approvedAt', x.approved_at) order by x.position)
      from report_steps x where x.report_id = r.id), '[]'))
   from reports r where r.created_by = $1 and r.report_date = ${today}::date) as report,
  nullif((select value from settings where key = '${DUE_TIME}'), '') as "dueTime",
  coalesce((select value = 'true' from settings where key = '${DISABLE_LATE_SUBMISSION}'), false) as "lateClosed",
  (select count(*)::int from mine where created_by = $1
     and (status in ('on_review', 'cancel_requested')
          or (extension_until is not null and status not in ('completed', 'cancelled')))) as "toAnswer",
  (select count(*)::int from mine where status = 'failed') as failed`;

/** A task nobody has to do any more, or one counted as late instead. */
const OVER = new Set(['completed', 'cancelled', 'failed']);

/** Still to happen, soonest first; a task given to several people once. */
export function soon(items: CalendarEvent[]): CalendarEvent[] {
  const groups = new Set<string>();
  const at = (event: CalendarEvent) => (event.type === 'task' ? event.endsAt : event.startsAt);
  return items
    .filter((event) => !OVER.has(event.status) && event.phase !== 'ended')
    .sort((a, b) => at(a).localeCompare(at(b)))
    .filter(({ group }) => !group || (!groups.has(group.id) && groups.add(group.id)));
}
