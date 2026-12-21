import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type { Actor } from '../auth/actor.js';
import { CalendarService } from '../calendar/calendar.service.js';
import { isDayOff } from '../checklists/checklists.service.js';
import { addDays, todayInKolkata } from '../common/dates.js';
import { PG_POOL } from '../db/tokens.js';
import { DeepCleanService } from '../deepclean/deepclean.service.js';
import type { PermissionKey } from '../permissions/menus.js';
import { RecordsService } from '../records/records.service.js';
import { monthStart } from '../sales/sales.dates.js';
import { SalesService } from '../sales/sales.service.js';
import { SHOWN_DAYS, stateOf } from './dashboard.service.js';
import { AHEAD_DAYS, NOTICES, OWN_TASKS, ownColumns, soon, type Own } from './own.js';

type Now = Own & {
  name: string;
  team: Array<{ id: string; name: string; reported: boolean; leave: { from: string; to: string; half: string } | null }>;
  reportsToApprove: number;
  takenToday: number;
};

/**
 * A salon manager's dashboard (docs/dashboard.md): their salon's day. What they fill in themselves comes whole
 * from its own module, so the screen can open it there and then; nothing of a menu they do not have.
 */
@Injectable()
export class SalonDashboardService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly sales: SalesService,
    private readonly records: RecordsService,
    private readonly deepCleans: DeepCleanService,
    private readonly calendar: CalendarService,
  ) {}

  async read(actor: Actor) {
    const today = todayInKolkata();
    const { menus } = actor;
    const salonId = actor.salonIds[0];
    if (!salonId) return { today, menus, salon: null };

    const has = (key: PermissionKey) => menus.includes(key);
    const seesTargets = has('sales') && has('sales:targets');
    const seesMoney = seesTargets || (has('sales') && has('sales:payments'));
    const month = monthStart();
    const [day, days, cleans, events, notices, targets, dayOff, now] = await Promise.all([
      has('checklists') ? this.records.getDay(actor, salonId, today) : null,
      has('checklists') ? this.records.listDays(actor, [salonId], addDays(today, 1 - SHOWN_DAYS), today) : [],
      has('deepclean') ? this.deepCleans.list(actor, 'open', 1) : null,
      has('calendar') ? this.calendar.list(actor, { from: today, to: addDays(today, AHEAD_DAYS - 1), except: 'announcement' }) : null,
      has('notices') ? this.calendar.current(actor, NOTICES) : null,
      seesMoney ? this.sales.targets(actor, month) : null,
      isDayOff(this.pool, today),
      this.now(actor, salonId, today),
    ]);
    const money = targets?.salons.find((salon) => salon.id === salonId);
    return {
      today,
      menus,
      salon: { id: salonId, name: now.name },
      checklist: day && { day, days: days.map((each) => ({ date: each.date, state: stateOf(each) })).reverse() },
      report: has('reports') ? { filed: now.report, dueTime: now.dueTime, lateClosed: now.lateClosed, dayOff } : null,
      deepCleans: cleans?.items.filter((clean) => clean.salonId === salonId) ?? null,
      team: now.team.map(({ reported, leave, ...person }) => ({
        ...person,
        reported: has('reports') ? reported : null,
        leave: has('leaves') ? leave : null,
      })),
      reportsToApprove: has('reports') ? now.reportsToApprove : 0,
      events: events && { soon: soon(events.items), toAnswer: now.toAnswer, failed: now.failed },
      notices,
      sales: money
        ? {
            month: month.slice(0, 7),
            target: seesTargets ? money.service + money.product : 0,
            total: money.achieved,
            today: now.takenToday,
          }
        : null,
    };
  }

  private async now(actor: Actor, salonId: string, today: string): Promise<Now> {
    const result = await this.pool.query<Now>(
      `with ${OWN_TASKS}
       select s.name,
              coalesce((select json_agg(json_build_object('id', u.id, 'name', u.name,
                  'reported', exists (select 1 from reports r where r.created_by = u.id and r.report_date = $3::date),
                  'leave', (select json_build_object('from', l.from_date, 'to', l.to_date, 'half', l.half) from leaves l
                            where l.person_id = u.id and l.status = 'approved'
                              and l.to_date >= $3::date and l.from_date < $3::date + ${AHEAD_DAYS}
                            order by l.from_date, l.id limit 1)) order by u.name, u.id)
                from users u where u.active and u.role = 'staff' and u.salon_id = s.id), '[]') as team,
              ${ownColumns('$3')},
              -- As reports.service approve: a staff report whose next step is the salon manager's.
              (select count(*)::int from (
                 select distinct on (x.report_id) x.level from report_steps x
                 join reports r on r.id = x.report_id join users u on u.id = r.created_by and u.role = 'staff'
                 where r.salon_id = s.id and not x.skipped and x.approved_at is null order by x.report_id, x.position) step
               where step.level = 'manager') as "reportsToApprove",
              (select coalesce(sum(p.service + p.product), 0)::int from payments p
               where p.salon_id = s.id and p.status = 'paid' and p.paid_on = $3::date) as "takenToday"
       from salons s where s.id = $2`,
      [actor.id, salonId, today],
    );
    return result.rows[0]!;
  }
}
