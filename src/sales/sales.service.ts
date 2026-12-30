import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type { Actor } from '../auth/actor.js';
import { PG_POOL } from '../db/tokens.js';
import { PointsSweeper } from '../points/points.sweeper.js';
import { monthName, monthStart, targetState } from './sales.dates.js';
import { assertSalonAccess } from '../common/scope.js';
import { conflict, notFound } from './sales.errors.js';

export type Amounts = { service: number; product: number };

/** One role's target in a salon's drawer (S19): this month's and last month's. */
export type RoleTarget = Amounts & { lastService: number; lastProduct: number };

/** A salon's role targets (S19): the salon manager's, and the one each of its staff is to reach. */
export type SalonRoles = {
  salonId: string;
  month: string;
  /** The salon's active manager, if it has one. */
  managerName: string | null;
  /** How many active staff the salon has: the staff target counts once for each. */
  staffCount: number;
  manager: RoleTarget;
  staff: RoleTarget;
  /** The salon manager, then the staff, each with the paid sales they recorded at the salon this month. */
  people: Array<{ userId: string; name: string; role: 'manager' | 'staff'; achieved: number }>;
};

type TargetRow = {
  id: string;
  name: string;
  managerName: string | null;
  clusterId: string | null;
  clusterName: string | null;
  service: number;
  product: number;
  /** Paid sales this month (service + product), for the progress bar. */
  achieved: number;
  /** The same split by service and product, and how many paid payments made it. */
  achievedService: number;
  achievedProduct: number;
  payments: number;
};

/**
 * Targets and the Sales settings (sales-module.md S2, S17): admin sets a salon's monthly target
 * while the month is open; cluster and salon managers read theirs.
 */
@Injectable()
export class SalesService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly points: PointsSweeper,
  ) {}

  async settings(): Promise<{ targetCloseDay: number }> {
    const result = await this.pool.query<{ targetCloseDay: number }>(
      'select target_close_day as "targetCloseDay" from sales_settings limit 1',
    );
    return { targetCloseDay: result.rows[0]?.targetCloseDay ?? 5 };
  }

  async saveSettings(actor: Actor, targetCloseDay: number): Promise<{ targetCloseDay: number }> {
    const result = await this.pool.query<{ targetCloseDay: number }>(
      `update sales_settings
       set target_close_day = $1, updated_by = $2, updated_at = now()
       returning target_close_day as "targetCloseDay"`,
      [targetCloseDay, actor.id],
    );
    return result.rows[0] ?? { targetCloseDay };
  }

  /** The caller's live salons with that month's targets, the cluster total's inputs and the open state. */
  async targets(actor: Actor, monthParam?: string) {
    const month = monthStart(monthParam);
    const result = await this.pool.query<{
      salons: TargetRow[];
      hasAny: boolean;
      closeDay: number;
    }>(
      `with t as (
         select s.id, s.name, u.name as "managerName", s.cluster_id as "clusterId", cu.name as "clusterName",
                coalesce(x.service, 0) as service, coalesce(x.product, 0) as product,
                coalesce(a.achieved, 0) as achieved,
                coalesce(a.service, 0) as "achievedService", coalesce(a.product, 0) as "achievedProduct",
                coalesce(a.payments, 0) as payments
         from salons s
         left join users u on u.id = s.manager_id
         left join users cu on cu.id = s.cluster_id
         left join sales_targets x on x.salon_id = s.id and x.month = $2::date
         -- Paid sales this month, for the card's progress bar; cancelled payments never count.
         left join lateral (
           select sum(p.service + p.product)::bigint as achieved, sum(p.service)::bigint as service,
                  sum(p.product)::bigint as product, count(*)::int as payments
           from payments p
           where p.salon_id = s.id and p.status = 'paid'
             and p.paid_on >= $2::date and p.paid_on < ($2::date + interval '1 month')::date
         ) a on true
         where s.archived = false and s.id = any($1::text[])
       )
       select coalesce((select json_agg(json_build_object(
                'id', t.id, 'name', t.name, 'managerName', t."managerName",
                'clusterId', t."clusterId", 'clusterName', t."clusterName",
                'service', t.service, 'product', t.product, 'achieved', t.achieved,
                'achievedService', t."achievedService", 'achievedProduct', t."achievedProduct", 'payments', t.payments)
                order by (t."clusterName" is null), t."clusterName", t.name) from t), '[]') as salons,
              coalesce((select bool_or(t.service > 0 or t.product > 0) from t), false) as "hasAny",
              (select target_close_day from sales_settings limit 1) as "closeDay"`,
      [actor.salonIds, month],
    );
    const { salons, hasAny, closeDay } = result.rows[0]!;
    const { open, closesOn } = targetState(month, closeDay ?? 5);
    return { month, open, closesOn, targetCloseDay: closeDay ?? 5, hasAny, salons };
  }

  /**
   * A salon's role targets for its drawer (S19): the manager's and the staff target, this month and
   * last, with the salon's manager and staff count so the drawer can show the salon's sum. One
   * statement.
   */
  async roles(actor: Actor, salonId: string, monthParam: string): Promise<SalonRoles> {
    assertSalonAccess(actor, salonId);
    const month = monthStart(monthParam);
    const result = await this.pool.query<{
      salonOk: boolean;
      managerName: string | null;
      staffCount: number;
      targets: Record<string, RoleTarget>;
      people: SalonRoles['people'];
    }>(
      `with s as (select id, manager_id from salons where id = $1 and archived = false),
       team as (
         select u.id, u.name, 'manager' as role from s join users u on u.id = s.manager_id where u.active
         union all
         select u.id, u.name, 'staff' from users u, s where u.salon_id = s.id and u.role = 'staff' and u.active
       )
       select exists(select 1 from s) as "salonOk",
              -- A person's sales are the paid payments they recorded at this salon this month.
              coalesce((select json_agg(json_build_object('userId', t.id, 'name', t.name, 'role', t.role,
                  'achieved', coalesce((select sum(p.service + p.product) from payments p
                    where p.salon_id = $1 and p.recorded_by = t.id and p.status = 'paid'
                      and p.paid_on >= $2::date and p.paid_on < ($2::date + interval '1 month')::date), 0))
                  order by (t.role = 'manager') desc, t.name) from team t), '[]') as people,
              (select u.name from s join users u on u.id = s.manager_id where u.active) as "managerName",
              (select count(*)::int from users u, s where u.salon_id = s.id and u.role = 'staff' and u.active) as "staffCount",
              (select json_object_agg(r.role, json_build_object(
                 'service', coalesce(m.service, 0), 'product', coalesce(m.product, 0),
                 'lastService', coalesce(p.service, 0), 'lastProduct', coalesce(p.product, 0)))
               from (values ('manager'), ('staff')) r(role)
               left join sales_role_targets m on m.salon_id = $1 and m.month = $2::date and m.role = r.role
               left join sales_role_targets p on p.salon_id = $1 and p.role = r.role
                 and p.month = ($2::date - interval '1 month')::date) as targets`,
      [salonId, month],
    );
    const row = result.rows[0]!;
    if (!row.salonOk) throw notFound('That salon does not exist.');
    return {
      salonId,
      month,
      managerName: row.managerName,
      staffCount: row.staffCount,
      manager: row.targets.manager!,
      staff: row.targets.staff!,
      people: row.people,
    };
  }

  /**
   * Saves a salon's role targets (S19) and sets the salon's target to the manager's (when it has an
   * active manager) plus the staff target times its active staff, in one statement: the open check
   * and every write happen together, so a month closing mid-request cannot slip through. A role at
   * 0/0 loses its row, as does the salon when the sum is 0/0.
   */
  async saveTarget(actor: Actor, salonId: string, monthParam: string, input: { manager: Amounts; staff: Amounts }) {
    const month = monthStart(monthParam);
    const result = await this.pool.query<{ open: boolean; salonOk: boolean; closeDay: number; service: number; product: number }>(
      `with cfg as (select target_close_day as close_day from sales_settings limit 1),
       today as (select (now() at time zone 'Asia/Kolkata')::date as d),
       state as (
         select c.close_day,
                exists(select 1 from salons where id = $1 and archived = false) as salon_ok,
                ($2::date > date_trunc('month', t.d)::date
                 or ($2::date = date_trunc('month', t.d)::date and extract(day from t.d) <= c.close_day)) as open
         from cfg c, today t
       ),
       ok as (select s.open and s.salon_ok as go from state s),
       roles (role, service, product) as (values ('manager', $3::int, $4::int), ('staff', $5::int, $6::int)),
       heads as (
         select (select count(*)::int from salons s join users u on u.id = s.manager_id
                 where s.id = $1 and u.active) as managers,
                (select count(*)::int from users where salon_id = $1 and role = 'staff' and active) as staff
       ),
       sums as (
         select ($3::int * h.managers + $5::int * h.staff)::bigint as service,
                ($4::int * h.managers + $6::int * h.staff)::bigint as product
         from heads h
       ),
       rup as (
         insert into sales_role_targets (salon_id, month, role, service, product, updated_by)
         select $1, $2::date, r.role, r.service, r.product, $7
         from roles r where (select go from ok) and (r.service > 0 or r.product > 0)
         on conflict (salon_id, month, role) do update
           set service = excluded.service, product = excluded.product,
               updated_by = excluded.updated_by, updated_at = now()
         returning role
       ),
       rdel as (
         delete from sales_role_targets t using roles r
         where t.salon_id = $1 and t.month = $2::date and t.role = r.role
           and r.service = 0 and r.product = 0 and (select go from ok)
         returning t.role
       ),
       up as (
         insert into sales_targets (salon_id, month, service, product, updated_by)
         select $1, $2::date, s.service, s.product, $7 from sums s, ok
         where ok.go and (s.service > 0 or s.product > 0)
         on conflict (salon_id, month) do update
           set service = excluded.service, product = excluded.product,
               updated_by = excluded.updated_by, updated_at = now()
         returning salon_id
       ),
       del as (
         delete from sales_targets
         where salon_id = $1 and month = $2::date and (select go from ok)
           and (select service = 0 and product = 0 from sums)
         returning salon_id
       )
       select (select open from state) as open,
              (select salon_ok from state) as "salonOk",
              (select close_day from state) as "closeDay",
              (select service from sums)::int as service,
              (select product from sums)::int as product`,
      [salonId, month, input.manager.service, input.manager.product, input.staff.service, input.staff.product, actor.id],
    );
    const state = result.rows[0]!;
    if (!state.salonOk) throw notFound('That salon does not exist.');
    if (!state.open) {
      throw conflict(`${monthName(month)} targets closed on ${state.closeDay} ${monthName(month)}.`);
    }
    this.points.requestSweep();
    return { salonId, month, service: state.service, product: state.product };
  }

}
