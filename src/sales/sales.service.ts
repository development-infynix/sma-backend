import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type { Actor } from '../auth/actor.js';
import { PG_POOL } from '../db/tokens.js';
import { monthName, monthStart, targetState } from './sales.dates.js';
import { conflict, notFound } from './sales.errors.js';

type TargetRow = {
  id: string;
  name: string;
  managerName: string | null;
  clusterId: string | null;
  clusterName: string | null;
  service: number;
  product: number;
};

/**
 * Targets and the Sales settings (sales-module.md S2, S17): admin sets a salon's monthly target
 * while the month is open; cluster and salon managers read theirs.
 */
@Injectable()
export class SalesService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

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
                coalesce(x.service, 0) as service, coalesce(x.product, 0) as product
         from salons s
         left join users u on u.id = s.manager_id
         left join users cu on cu.id = s.cluster_id
         left join sales_targets x on x.salon_id = s.id and x.month = $2::date
         where s.archived = false and s.id = any($1::text[])
       )
       select coalesce((select json_agg(json_build_object(
                'id', t.id, 'name', t.name, 'managerName', t."managerName",
                'clusterId', t."clusterId", 'clusterName', t."clusterName",
                'service', t.service, 'product', t.product)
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
   * Sets or clears (0/0) one salon's target. One statement: the open check, the salon check and the
   * write happen together, so a month closing mid-request cannot slip through.
   */
  async saveTarget(actor: Actor, salonId: string, monthParam: string, input: { service: number; product: number }) {
    const month = monthStart(monthParam);
    const result = await this.pool.query<{ open: boolean; salonOk: boolean; closeDay: number }>(
      `with cfg as (select target_close_day as close_day from sales_settings limit 1),
       today as (select (now() at time zone 'Asia/Kolkata')::date as d),
       state as (
         select c.close_day,
                exists(select 1 from salons where id = $1 and archived = false) as salon_ok,
                ($2::date > date_trunc('month', t.d)::date
                 or ($2::date = date_trunc('month', t.d)::date and extract(day from t.d) <= c.close_day)) as open
         from cfg c, today t
       ),
       up as (
         insert into sales_targets (salon_id, month, service, product, updated_by)
         select $1, $2::date, $3, $4, $5 from state where open and ($3 > 0 or $4 > 0)
         on conflict (salon_id, month) do update
           set service = excluded.service, product = excluded.product,
               updated_by = excluded.updated_by, updated_at = now()
         returning salon_id
       ),
       del as (
         delete from sales_targets
         where salon_id = $1 and month = $2::date and $3 = 0 and $4 = 0
           and exists (select 1 from state where open)
         returning salon_id
       )
       select (select open from state) as open,
              (select salon_ok from state) as "salonOk",
              (select close_day from state) as "closeDay"`,
      [salonId, month, input.service, input.product, actor.id],
    );
    const state = result.rows[0]!;
    if (!state.salonOk) throw notFound('That salon does not exist.');
    if (!state.open) {
      throw conflict(`${monthName(month)} targets closed on ${state.closeDay} ${monthName(month)}.`);
    }
    return { salonId, month, service: input.service, product: input.product };
  }

  /** Fills a month from the previous one, only while it is open and has no target yet (S18). */
  async copyTargets(actor: Actor, monthParam: string) {
    const month = monthStart(monthParam);
    const result = await this.pool.query<{ open: boolean; existing: number; copied: number }>(
      `with cfg as (select target_close_day as close_day from sales_settings limit 1),
       today as (select (now() at time zone 'Asia/Kolkata')::date as d),
       state as (
         select ($1::date > date_trunc('month', d)::date
                 or ($1::date = date_trunc('month', d)::date and extract(day from d) <= close_day)) as open
         from cfg, today
       ),
       existing as (
         select count(*)::int as n from sales_targets
         where month = $1::date and (service > 0 or product > 0)
       ),
       ins as (
         insert into sales_targets (salon_id, month, service, product, updated_by)
         select s.id, $1::date, t.service, t.product, $2
         from salons s
         join sales_targets t on t.salon_id = s.id and t.month = ($1::date - interval '1 month')::date
         where s.archived = false
           and (select open from state)
           and (select n from existing) = 0
         on conflict (salon_id, month) do update
           set service = excluded.service, product = excluded.product,
               updated_by = excluded.updated_by, updated_at = now()
         returning 1
       )
       select (select open from state) as open,
              (select n from existing) as existing,
              (select count(*)::int from ins) as copied`,
      [month, actor.id],
    );
    const state = result.rows[0]!;
    if (!state.open) throw conflict(`${monthName(month)} targets are closed.`);
    if (state.existing > 0) throw conflict('This month already has targets. Clear them before copying.');
    return { month, copied: state.copied };
  }
}
