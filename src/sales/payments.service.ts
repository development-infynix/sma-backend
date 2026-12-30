import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type { Actor } from '../auth/actor.js';
import { CleanError, cleanClient } from '../clients/clean.js';
import { todayInKolkata } from '../common/dates.js';
import { assertSalonAccess } from '../common/scope.js';
import { PG_POOL } from '../db/tokens.js';
import { PointsSweeper } from '../points/points.sweeper.js';
import { checkPaymentDate, indiaDay, monthStart } from './sales.dates.js';
import {
  conflict,
  duplicate,
  forbidden,
  invalid,
  isForeignKeyViolation,
  iso,
  notFound,
} from './sales.errors.js';
import type { ListPaymentsDto, RecordPaymentDto, UpdatePaymentDto } from './sales.dto.js';

export const PAGE_SIZE = 100;
const HISTORY_PAGE = 20;
const PICKER_SIZE = 20;

type Payment = {
  id: string;
  paidOn: string;
  service: number;
  product: number;
  total: number;
  method: string;
  status: 'paid' | 'cancelled';
  note: string | null;
  cancelReason: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
  client: { id: string; name: string; phone: string | null };
  salon: { id: string; name: string };
  recordedBy: { id: string; name: string } | null;
  cancelledBy: { id: string; name: string } | null;
};

type Row = {
  id: string;
  paidOn: string;
  service: number;
  product: number;
  total: number;
  method: string;
  status: 'paid' | 'cancelled';
  note: string | null;
  cancelReason: string | null;
  cancelledAt: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  salonId: string;
  clientId: string;
  recordedById: string | null;
  client: Payment['client'];
  salon: Payment['salon'];
  recordedBy: Payment['recordedBy'];
  cancelledBy: Payment['cancelledBy'];
};

const PAYMENT_COLUMNS = `p.id, p.paid_on::text as "paidOn", p.service, p.product,
       p.service + p.product as total, p.method, p.status, p.note,
       p.cancel_reason as "cancelReason", p.cancelled_at as "cancelledAt",
       p.created_at as "createdAt", p.updated_at as "updatedAt",
       p.salon_id as "salonId", p.client_id as "clientId", p.recorded_by as "recordedById",
       json_build_object('id', c.id, 'name', c.name, 'phone', c.phone) as client,
       json_build_object('id', s.id, 'name', s.name) as salon,
       case when u.id is null then null else json_build_object('id', u.id, 'name', u.name) end as "recordedBy",
       case when cb.id is null then null else json_build_object('id', cb.id, 'name', cb.name) end as "cancelledBy"`;

const PAYMENT_JOINS = `join clients c on c.id = p.client_id
       join salons s on s.id = p.salon_id
       left join users u on u.id = p.recorded_by
       left join users cb on cb.id = p.cancelled_by`;

/** Inserts the payment and its "created" log row in one statement, returning the payment. */
const INSERT_PAYMENT = `with ins as (
         insert into payments (id, salon_id, client_id, paid_on, service, product, method, note, recorded_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         returning *
       ),
       logged as (
         insert into payment_activity_log (payment_id, actor_id, action, meta)
         select ins.id, $9, 'created',
                jsonb_build_object('paidOn', ins.paid_on::text, 'service', ins.service,
                                   'product', ins.product, 'method', ins.method)
         from ins
       )
       select ${PAYMENT_COLUMNS} from ins p ${PAYMENT_JOINS}`;

/**
 * Payments (sales-module.md S5–S8, S11–S15): recorded by the salon's people, seen by salon,
 * changed by the recorder on the day it was recorded (admin any time), cancelled never deleted.
 */
@Injectable()
export class PaymentsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly points: PointsSweeper,
  ) {}

  /** 100 a page, newest first; totals sum only paid payments, whatever the status filter shows. */
  async list(actor: Actor, query: ListPaymentsDto) {
    const month = monthStart(query.month);
    if (query.salonId) assertSalonAccess(actor, query.salonId);
    const page = query.page ?? 1;
    const status = query.status ?? 'paid';
    const text = query.q?.trim() || null;
    const like = text ? `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const digits = text?.replace(/\D/g, '') ?? '';
    const phoneLike = digits.length >= 3 ? `%${digits}%` : null;

    const result = await this.pool.query<{
      total: number;
      items: Row[];
      totals: { service: number; product: number; total: number };
    }>(
      `with f as (
         select p.id, p.paid_on, p.created_at
         from payments p
         join clients c on c.id = p.client_id
         where p.salon_id = any($1::text[])
           and p.paid_on >= $2::date and p.paid_on < ($2::date + interval '1 month')
           and ($3::text is null or p.salon_id = $3)
           and ($4::text is null or p.method = $4)
           and ($5::text = 'all' or p.status = $5)
           and ($6::text is null or c.name ilike $6 or ($7::text is not null and c.phone like $7))
       ),
       pg as (
         select id from f order by paid_on desc, created_at desc, id desc
         limit ${PAGE_SIZE} offset $8
       ),
       item as (
         select ${PAYMENT_COLUMNS}
         from payments p
         ${PAYMENT_JOINS}
         where p.id in (select id from pg)
       )
       select (select count(*)::int from f) as total,
              coalesce((select json_agg(i order by i."paidOn" desc, i."createdAt" desc, i.id desc) from item i), '[]') as items,
              (select json_build_object(
                        'service', coalesce(sum(p.service), 0),
                        'product', coalesce(sum(p.product), 0),
                        'total', coalesce(sum(p.service + p.product), 0))
               from f join payments p on p.id = f.id
               where p.status = 'paid') as totals`,
      [actor.salonIds, month, query.salonId ?? null, query.method ?? null, status, like, phoneLike, (page - 1) * PAGE_SIZE],
    );
    const { total, items, totals } = result.rows[0]!;
    return {
      items: items.map(toPayment),
      total,
      page,
      pageSize: PAGE_SIZE,
      totalPages: Math.ceil(total / PAGE_SIZE),
      totals,
    };
  }

  /** The client picker (S13): name and phone, 20 matches. Everyone who records payments may use it. */
  async picker(q?: string): Promise<Array<{ id: string; name: string; phone: string | null }>> {
    const text = q?.trim() || null;
    const like = text ? `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const digits = text?.replace(/\D/g, '') ?? '';
    const phoneLike = digits.length >= 3 ? `%${digits}%` : null;
    const result = await this.pool.query<{ id: string; name: string; phone: string | null }>(
      `select id, name, phone from clients
       where ($1::text is null or name ilike $1 or ($2::text is not null and phone like $2))
       order by created_at desc, id desc
       limit ${PICKER_SIZE}`,
      [like, phoneLike],
    );
    return result.rows;
  }

  async get(actor: Actor, id: string): Promise<Payment> {
    const result = await this.pool.query<Row>(
      `select ${PAYMENT_COLUMNS} from payments p ${PAYMENT_JOINS} where p.id = $1`,
      [id],
    );
    const row = result.rows[0];
    if (!row) throw notFound('That payment does not exist.');
    assertSalonAccess(actor, row.salonId);
    return toPayment(row);
  }

  /** The payment's log, newest first, 20 a page; the payment's salon is checked in the same statement. */
  async history(actor: Actor, id: string, page = 1) {
    const result = await this.pool.query<{
      salonId: string;
      id: string | null;
      action: string | null;
      meta: Record<string, unknown> | null;
      createdAt: Date | null;
      actorId: string | null;
      actorName: string | null;
    }>(
      `with p as (select id, salon_id from payments where id = $1)
       select p.salon_id as "salonId", l.id::text as id, l.action, l.meta,
              l.created_at as "createdAt", l.actor_id as "actorId", a.name as "actorName"
       from p
       left join payment_activity_log l on l.payment_id = p.id
       left join users a on a.id = l.actor_id
       order by l.id desc nulls last
       limit ${HISTORY_PAGE + 1} offset $2`,
      [id, (page - 1) * HISTORY_PAGE],
    );
    if (!result.rows.length) throw notFound('That payment does not exist.');
    const { salonId } = result.rows[0]!;
    assertSalonAccess(actor, salonId);
    const rows = result.rows.filter((row) => row.id !== null).slice(0, HISTORY_PAGE);
    return {
      items: rows.map((row) => ({
        id: row.id,
        action: row.action,
        meta: row.meta ?? {},
        createdAt: row.createdAt ? iso(row.createdAt) : null,
        actor: row.actorId ? { id: row.actorId, name: row.actorName ?? 'Someone' } : null,
      })),
      page,
      hasMore: result.rows.filter((row) => row.id !== null).length > HISTORY_PAGE,
    };
  }

  /** Records a payment for a picked client or a new one (S13), with its log row. */
  async record(actor: Actor, input: RecordPaymentDto): Promise<Payment> {
    const hasClient = input.clientId !== undefined;
    const hasNew = input.newClient !== undefined;
    if (hasClient === hasNew) throw invalid('Choose a client or add a new one.');
    if (input.service + input.product <= 0) throw invalid('Enter a service or product amount.');
    if ((actor.role === 'staff' || actor.role === 'manager') && actor.salonIds.length === 0) {
      throw invalid('You are not allocated to a salon yet.');
    }
    assertSalonAccess(actor, input.salonId);
    checkPaymentDate(actor.role, input.paidOn);
    const note = input.note?.trim() || null;

    const payment = hasClient ? await this.insert(actor, input, input.clientId!, note) : await this.insertWithNewClient(actor, input, note);
    this.points.requestSweep();
    return payment;
  }

  /** Changed fields only; the recorder on the day it was recorded, admin any time (S8). */
  async update(actor: Actor, id: string, input: UpdatePaymentDto): Promise<Payment> {
    const db = await this.pool.connect();
    try {
      await db.query('begin');
      const locked = await db.query<Row>(
        `select ${PAYMENT_COLUMNS} from payments p ${PAYMENT_JOINS} where p.id = $1 for update of p`,
        [id],
      );
      const row = locked.rows[0];
      if (!row) throw notFound('That payment does not exist.');
      assertSalonAccess(actor, row.salonId);
      this.assertMayChange(actor, row);
      if (row.status !== 'paid') throw conflict('This payment was cancelled.');

      const next = {
        clientId: input.clientId ?? row.clientId,
        paidOn: input.paidOn ?? row.paidOn,
        service: input.service ?? row.service,
        product: input.product ?? row.product,
        method: input.method ?? row.method,
        note: input.note === undefined ? row.note : input.note.trim() || null,
      };
      if (next.service + next.product <= 0) throw invalid('Enter a service or product amount.');
      const changes: Array<{ field: string; from: unknown; to: unknown }> = [];
      if (next.clientId !== row.clientId) changes.push({ field: 'client', from: row.client.name, to: next.clientId });
      if (next.paidOn !== row.paidOn) changes.push({ field: 'paidOn', from: row.paidOn, to: next.paidOn });
      if (next.service !== row.service) changes.push({ field: 'service', from: row.service, to: next.service });
      if (next.product !== row.product) changes.push({ field: 'product', from: row.product, to: next.product });
      if (next.method !== row.method) changes.push({ field: 'method', from: row.method, to: next.method });
      if (next.note !== row.note) changes.push({ field: 'note', from: row.note, to: next.note });

      if (!changes.length) {
        await db.query('commit');
        return toPayment(row);
      }
      if (next.paidOn !== row.paidOn) checkPaymentDate(actor.role, next.paidOn);

      const result = await db.query<Row>(
        `with upd as (
           update payments
           set client_id = $2, paid_on = $3, service = $4, product = $5, method = $6, note = $7, updated_at = now()
           where id = $1
           returning *
         ),
         logged as (
           insert into payment_activity_log (payment_id, actor_id, action, meta)
           select upd.id, $8, 'updated', $9::jsonb from upd
         )
         select ${PAYMENT_COLUMNS} from upd p ${PAYMENT_JOINS}`,
        [
          id,
          next.clientId,
          next.paidOn,
          next.service,
          next.product,
          next.method,
          next.note,
          actor.id,
          JSON.stringify({ changes }),
        ],
      );
      await db.query('commit');
      this.points.requestSweep();
      return toPayment(result.rows[0]!);
    } catch (error) {
      await db.query('rollback');
      if (isForeignKeyViolation(error)) throw invalid('Choose a client from the list.');
      throw error;
    } finally {
      db.release();
    }
  }

  /** Paid → cancelled, with an optional reason; keeps the row and logs it. */
  async cancel(actor: Actor, id: string, reason?: string): Promise<Payment> {
    const db = await this.pool.connect();
    try {
      await db.query('begin');
      const locked = await db.query<Row>(
        `select ${PAYMENT_COLUMNS} from payments p ${PAYMENT_JOINS} where p.id = $1 for update of p`,
        [id],
      );
      const row = locked.rows[0];
      if (!row) throw notFound('That payment does not exist.');
      assertSalonAccess(actor, row.salonId);
      this.assertMayChange(actor, row);
      if (row.status !== 'paid') throw conflict('This payment was already cancelled.');

      const text = reason?.trim() || null;
      const result = await db.query<Row>(
        `with upd as (
           update payments
           set status = 'cancelled', cancelled_at = now(), cancelled_by = $2, cancel_reason = $3, updated_at = now()
           where id = $1
           returning *
         ),
         logged as (
           insert into payment_activity_log (payment_id, actor_id, action, meta)
           select upd.id, $2, 'cancelled', jsonb_build_object('reason', $3) from upd
         )
         select ${PAYMENT_COLUMNS} from upd p ${PAYMENT_JOINS}`,
        [id, actor.id, text],
      );
      await db.query('commit');
      this.points.requestSweep();
      return toPayment(result.rows[0]!);
    } catch (error) {
      await db.query('rollback');
      throw error;
    } finally {
      db.release();
    }
  }

  private async insert(actor: Actor, input: RecordPaymentDto, clientId: string, note: string | null): Promise<Payment> {
    try {
      const result = await this.pool.query<Row>(INSERT_PAYMENT, [
        randomUUID(),
        input.salonId,
        clientId,
        input.paidOn,
        input.service,
        input.product,
        input.method,
        note,
        actor.id,
      ]);
      return toPayment(result.rows[0]!);
    } catch (error) {
      if (isForeignKeyViolation(error)) throw invalid('Choose a client from the list.');
      throw error;
    }
  }

  /**
   * Creates the client and the payment together; a duplicate client rolls everything back and
   * answers 409 naming the client already holding that email or phone.
   */
  private async insertWithNewClient(actor: Actor, input: RecordPaymentDto, note: string | null): Promise<Payment> {
    const client = clean(() => cleanClient(input.newClient ?? {}));
    const clientSalonId =
      actor.role === 'staff' || actor.role === 'manager' ? (actor.salonIds[0] ?? null) : null;
    const db = await this.pool.connect();
    try {
      await db.query('begin');
      const created = await db.query<{ id: string }>(
        `with ins as (
           insert into clients (id, name, email, phone, custom_fields, source, salon_id, created_by)
           values ($1, $2, $3, $4, '{}'::jsonb, 'manual', $5, $6)
           on conflict do nothing
           returning *
         )
         insert into client_activity_log (client_id, actor_id, action, meta)
         select ins.id, $6, 'created',
                jsonb_build_object('source', 'manual', 'salonId', ins.salon_id,
                                   'salonName', (select name from salons where id = ins.salon_id))
         from ins
         returning client_id as id`,
        [randomUUID(), client.name, client.email, client.phone, clientSalonId, actor.id],
      );
      const clientId = created.rows[0]?.id;
      if (!clientId) {
        await db.query('rollback');
        throw await this.duplicateOf(client.email, client.phone);
      }
      const result = await db.query<Row>(INSERT_PAYMENT, [
        randomUUID(),
        input.salonId,
        clientId,
        input.paidOn,
        input.service,
        input.product,
        input.method,
        note,
        actor.id,
      ]);
      await db.query('commit');
      return toPayment(result.rows[0]!);
    } catch (error) {
      await db.query('rollback');
      throw error;
    } finally {
      db.release();
    }
  }

  /** The 409 for a duplicate client, naming the client that already has it (Clients D2). */
  private async duplicateOf(email: string | null, phone: string | null) {
    const found = await this.pool.query<{ id: string; name: string; sameEmail: boolean }>(
      `select id, name, ($1::text is not null and email = $1) as "sameEmail"
       from clients
       where ($1::text is not null and email = $1) or ($2::text is not null and phone = $2)
       order by "sameEmail" desc
       limit 1`,
      [email, phone],
    );
    const other = found.rows[0];
    if (!other) return invalid('That client changed while you were saving. Try again.');
    const field = other.sameEmail ? 'email' : 'phone';
    const what = field === 'email' ? 'this email' : 'this phone number';
    return duplicate(`A client with ${what} already exists: ${other.name}.`, {
      field,
      clientId: other.id,
      clientName: other.name,
    });
  }

  /** S8: the recorder until the end of the India day they recorded it; admin always. */
  private assertMayChange(actor: Actor, row: Row): void {
    if (actor.role === 'admin') return;
    if (row.recordedById !== actor.id) throw forbidden('Only the person who recorded a payment can change it.');
    if (indiaDay(row.createdAt) !== todayInKolkata()) {
      throw forbidden('Only admin can change a payment after the day it was recorded.');
    }
  }
}

function toPayment(row: Row): Payment {
  return {
    id: row.id,
    paidOn: row.paidOn,
    service: row.service,
    product: row.product,
    total: row.total,
    method: row.method,
    status: row.status,
    note: row.note,
    cancelReason: row.cancelReason,
    cancelledAt: row.cancelledAt ? iso(row.cancelledAt) : null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    client: row.client,
    salon: row.salon,
    recordedBy: row.recordedBy,
    cancelledBy: row.cancelledBy,
  };
}

/** Runs a cleaning step, turning its message into a 400. */
function clean<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof CleanError) throw invalid(error.message);
    throw error;
  }
}
