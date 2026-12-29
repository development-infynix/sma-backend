import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type { Actor } from '../auth/actor.js';
import { addDays, todayInKolkata } from '../common/dates.js';
import { ContestsService } from '../contests/contests.service.js';
import { PG_POOL } from '../db/tokens.js';
import { PERMISSION_KEYS, type PermissionKey } from '../permissions/menus.js';
import { DeepCleanService } from '../deepclean/deepclean.service.js';
import { RecordsService, type DaySummary } from '../records/records.service.js';
import { monthStart } from '../sales/sales.dates.js';
import { invalid } from '../sales/sales.errors.js';
import { SalesService } from '../sales/sales.service.js';
import { EFFECTIVE_STATUS } from '../calendar/settle.js';

/** The checklist days shown, and how far back one can still wait for approval. */
export const SHOWN_DAYS = 14;
const WAITING_DAYS = 31;

type Money = {
  days: Array<{ date: string; service: number; product: number; payments: number }>;
  methods: Array<{ method: 'cash' | 'upi' | 'card'; total: number; payments: number }>;
  cleaned: number;
};

type Now = {
  clients: { total: number; added: number };
  roles: { cluster: number; manager: number; staff: number; hr: number };
  staffBySalon: Record<string, number>;
  reportsFiled: number;
  reportsToApprove: number;
  away: Array<Away>;
  leavesWaiting: Array<Away & { waitingFor: 'hr' | 'admin' }>;
  leavesForAdmin: number;
  leavesForHr: number;
  tasksToAnswer: number;
  tasksFailed: number;
  tasksOpen: number;
  contestDone: Record<string, number>;
};

type Away = { id: string; name: string; role: string; salonName: string | null; type: string; from: string; to: string; half: string; reason: string | null };

/** What a salon's day comes to in the dashboard's grid. */
export type DayState = 'approved' | 'waiting' | 'unapproved' | 'rejected' | 'missed' | 'open' | 'off';

export function stateOf({ status, approval }: DaySummary): DayState {
  if (status === 'exempt') return 'off';
  if (status === 'missed') return 'missed';
  if (status !== 'submitted') return 'open';
  if (approval === 'approved' || approval === 'rejected') return approval;
  return approval === 'expired' ? 'unapproved' : 'waiting';
}

/**
 * The whole dashboard in one read (docs/dashboard.md). Targets, checklists, contests and deep cleans come
 * from their own services, so their rules are never repeated here; the rest is two statements. Admin gets the
 * chain; a cluster manager their own salons, and nothing of a menu they do not have.
 */
@Injectable()
export class DashboardService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly sales: SalesService,
    private readonly records: RecordsService,
    private readonly contests: ContestsService,
    private readonly deepCleans: DeepCleanService,
  ) {}

  async read(actor: Actor, monthParam?: string) {
    const today = todayInKolkata();
    const month = monthStart(monthParam);
    if (month > today) throw invalid('Choose this month or an earlier one.');

    const menus: PermissionKey[] = actor.role === 'admin' ? [...PERMISSION_KEYS] : actor.menus;
    const has = (key: PermissionKey) => menus.includes(key);
    const seesTargets = has('sales') && has('sales:targets');
    const seesPayments = has('sales') && has('sales:payments');
    const seesMoney = seesTargets || seesPayments;

    const [targets, days, contests, cleans, money, now] = await Promise.all([
      this.sales.targets(actor, month),
      this.records.listDays(actor, undefined, addDays(today, 1 - WAITING_DAYS), today),
      has('contests') ? this.contests.list(actor, 'live', 1) : { items: [] },
      has('deepclean') ? this.deepCleans.list(actor, 'open', 1) : { items: [] },
      this.money(actor, month),
      this.now(actor, month, today),
    ]);

    const since = addDays(today, 1 - SHOWN_DAYS);
    const working = days.some((day) => day.date === today && day.status !== 'exempt');
    const { roles } = now;
    return {
      role: actor.role,
      /** What the reader may see: the screen leaves out the cards of the others, and their figures are empty here. */
      menus,
      today,
      month: month.slice(0, 7),
      targetsOpen: targets.open,
      salons: targets.salons.map((salon) => ({
        id: salon.id,
        name: salon.name,
        managerName: salon.managerName,
        target: seesTargets ? salon.service + salon.product : 0,
        service: seesMoney ? salon.achievedService : 0,
        product: seesMoney ? salon.achievedProduct : 0,
        payments: seesMoney ? salon.payments : 0,
        staff: now.staffBySalon[salon.id] ?? 0,
      })),
      targets: {
        service: seesTargets ? targets.salons.reduce((sum, salon) => sum + salon.service, 0) : 0,
        product: seesTargets ? targets.salons.reduce((sum, salon) => sum + salon.product, 0) : 0,
      },
      days: seesPayments ? money.days.filter((day) => day.date >= month) : [],
      lastMonth: !seesPayments ? [] : money.days.filter((day) => day.date < month).map(({ date, service, product }) => ({ date, total: service + product })),
      methods: seesPayments ? money.methods : [],
      clients: has('clients') ? now.clients : { total: 0, added: 0 },
      team: roles,
      checklists: {
        days: !has('checklists') ? [] : days.filter((day) => day.date >= since).map((day) => ({ salonId: day.salonId, date: day.date, state: stateOf(day) })),
        toApprove: !has('checklists') ? 0 : days.filter((day) => day.approval === `waiting_${actor.role}` && day.approvalOpen).length,
      },
      reports: has('reports')
        ? { filed: now.reportsFiled, expected: working ? roles.cluster + roles.manager + roles.staff : 0, toApprove: now.reportsToApprove }
        : { filed: 0, expected: 0, toApprove: 0 },
      contests: contests.items.map(({ id, title, kind, status, startDate, endDate, joinBy, joined, waiting, canCheck, tasks }) => ({
        id, title, kind, status, startDate, endDate, joinBy, joined, waiting, canCheck,
        tasks: tasks.length,
        done: now.contestDone[id] ?? 0,
      })),
      deepCleans: {
        open: cleans.items.map(({ id, salonName, date, status, waitingFor }) => ({ id, salonName, date, status, waitingFor })),
        approved: has('deepclean') ? money.cleaned : 0,
      },
      leaves: has('leaves')
        ? { away: now.away, waiting: now.leavesWaiting, forAdmin: now.leavesForAdmin, forHr: now.leavesForHr }
        : { away: [], waiting: [], forAdmin: 0, forHr: 0 },
      tasks: has('calendar')
        ? { toAnswer: now.tasksToAnswer, failed: now.tasksFailed, open: now.tasksOpen }
        : { toAnswer: 0, failed: 0, open: 0 },
    };
  }

  /** The month's paid payments, with the month before for comparison. Cancelled ones never count. */
  private async money(actor: Actor, month: string): Promise<Money> {
    const result = await this.pool.query<Money>(
      `with p as (
         select paid_on, service, product, method, paid_on >= $2::date as here
         from payments
         where status = 'paid' and salon_id = any($1::text[])
           and paid_on >= ($2::date - interval '1 month')::date and paid_on < ($2::date + interval '1 month')::date
       )
       select coalesce((select json_agg(json_build_object('date', d.paid_on, 'service', d.service, 'product', d.product, 'payments', d.payments) order by d.paid_on)
                from (select paid_on, sum(service) as service, sum(product) as product, count(*) as payments from p group by paid_on) d), '[]') as days,
              coalesce((select json_agg(json_build_object('method', m.method, 'total', m.total, 'payments', m.payments) order by m.method)
                from (select method, sum(service + product) as total, count(*) as payments from p where here group by method) m), '[]') as methods,
              (select count(*)::int from deep_cleans c where c.salon_id = any($1::text[])
                 and c.date >= $2::date and c.date < ($2::date + interval '1 month')::date
                 and exists (select 1 from deep_clean_approvals a where a.deep_clean_id = c.id and a.final)) as cleaned`,
      [actor.salonIds, month],
    );
    return result.rows[0]!;
  }

  /**
   * The directory, the people away and what waits, as of now. A cluster manager ($4 false) gets the managers and
   * staff of their salons, the clients who ever paid there (DB2), and the tasks they gave or were given (DB3).
   */
  private async now(actor: Actor, month: string, today: string): Promise<Now> {
    const result = await this.pool.query<Now>(
      `with people as (
         select u.id, u.role, u.salon_id from users u
         where u.active and ($4::boolean
           or (u.role = 'staff' and u.salon_id = any($5::text[]))
           or (u.role = 'manager' and exists (select 1 from salons s where s.manager_id = u.id and s.id = any($5::text[]))))
       ),
       -- As leaves.service VISIBLE: the managers and staff of their salons, by the salon the leave was asked in.
       off as (
         select l.id, u.name, u.role, s.name as "salonName", l.type, l.from_date, l.to_date, l.half, l.reason, l.status,
                l.status = 'hr_approved' or u.role = 'hr' or not coalesce((select admin_approval from leave_settings limit 1), true) as admin,
                json_build_object('id', l.id, 'name', u.name, 'role', u.role, 'salonName', s.name, 'type', l.type,
                  'from', l.from_date, 'to', l.to_date, 'half', l.half, 'reason', l.reason) as item
         from leaves l join users u on u.id = l.person_id left join salons s on s.id = l.salon_id
         where $4::boolean or (u.role in ('manager', 'staff') and l.salon_id = any($5::text[]))
       ),
       waiting as (select * from off where status in ('pending', 'hr_approved')),
       tasks as (
         select ${EFFECTIVE_STATUS} as status, ends_at, created_by, extension_until from calendar_events e
         where e.type = 'task' and ($4::boolean or e.created_by = $1 or e.assignee_id = $1)
       ),
       -- The directory for admin; for a cluster manager whoever paid at their salons, since their first payment there.
       known as (
         select (created_at at time zone 'Asia/Kolkata')::date as since from clients where $4::boolean
         union all
         select min(paid_on) from payments
         where not $4::boolean and status = 'paid' and salon_id = any($5::text[]) group by client_id
       )
       select json_build_object(
                'total', (select count(*) from known),
                'added', (select count(*) from known where since >= $2::date and since < ($2::date + interval '1 month')::date)) as clients,
              (select json_build_object(
                'cluster', count(*) filter (where role = 'cluster'), 'manager', count(*) filter (where role = 'manager'),
                'staff', count(*) filter (where role = 'staff'), 'hr', count(*) filter (where role = 'hr'))
               from people) as roles,
              coalesce((select json_object_agg(s.salon_id, s.n) from (
                 select salon_id, count(*) as n from people where role = 'staff' and salon_id is not null group by salon_id) s), '{}') as "staffBySalon",
              (select count(*)::int from reports r join people u on u.id = r.created_by where r.report_date = $3::date) as "reportsFiled",
              -- As reports.service approve: the next step not done yet is the reader's own, at their salons.
              (select count(*)::int from (
                 select distinct on (rs.report_id) rs.level, r.salon_id from report_steps rs join reports r on r.id = rs.report_id
                 where not rs.skipped and rs.approved_at is null order by rs.report_id, rs.position) step
               where case when $4::boolean then step.level = 'admin'
                          else step.level = 'cluster' and step.salon_id = any($5::text[]) end) as "reportsToApprove",
              coalesce((select json_agg(item order by from_date, name, id) from off
                where status = 'approved' and to_date >= $3::date and from_date <= $3::date + 7), '[]') as away,
              coalesce((select json_agg(item::jsonb || jsonb_build_object('waitingFor', case when admin then 'admin' else 'hr' end)
                  order by from_date, name, id) from waiting), '[]') as "leavesWaiting",
              (select count(*)::int from waiting where admin) as "leavesForAdmin",
              (select count(*)::int from waiting where not admin) as "leavesForHr",
              (select count(*)::int from tasks where created_by = $1
                 and (status in ('on_review', 'cancel_requested')
                      or (extension_until is not null and status not in ('completed', 'cancelled')))) as "tasksToAnswer",
              -- The calendar marks a task failed when it is next read; one past its deadline counts already.
              (select count(*)::int from tasks where status = 'failed'
                 or (status in ('assigned', 'in_progress') and ends_at < now())) as "tasksFailed",
              (select count(*)::int from tasks where status not in ('completed', 'cancelled')) as "tasksOpen",
              coalesce((select json_object_agg(e.contest_id, e.n) from (
                 select e.contest_id, count(*) as n from contest_entries e
                 join contest_participants p on p.contest_id = e.contest_id and p.user_id = e.user_id and p.removed_at is null
                 where e.status <> 'rejected' group by e.contest_id) e), '{}') as "contestDone"`,
      [actor.id, month, today, actor.role === 'admin', actor.salonIds],
    );
    return result.rows[0]!;
  }
}
