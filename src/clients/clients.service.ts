import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { Actor } from '../auth/actor.js';
import { PG_POOL } from '../db/tokens.js';
import { CleanError, cleanClient, cleanCustomFields, cleanEmail, cleanName, cleanPhone, requireContact } from './clean.js';
import { duplicate, invalid, isUniqueViolation, iso, notFound } from './errors.js';

export const PAGE_SIZE = 100;
const HISTORY_PAGE = 20;

export type Client = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  customFields: Record<string, string>;
  source: 'manual' | 'imported';
  import: { id: string; name: string } | null;
  salon: { id: string; name: string } | null;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
};

type Row = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  customFields: Record<string, string>;
  source: Client['source'];
  importId: string | null;
  importName: string | null;
  salonId: string | null;
  salonName: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
};

/** One column list for every read and write; `c` is the client (the table or a CTE's rows). */
export const COLUMNS = `c.id, c.name, c.email, c.phone, c.custom_fields as "customFields", c.source,
       c.import_id as "importId", ci.name as "importName", c.salon_id as "salonId", cs.name as "salonName",
       c.created_by as "createdBy", cu.name as "createdByName", c.created_at as "createdAt", c.updated_at as "updatedAt"`;
export const JOINS = `left join client_imports ci on ci.id = c.import_id
       left join salons cs on cs.id = c.salon_id
       left join users cu on cu.id = c.created_by`;

type Input = { name?: string; email?: string; phone?: string; customFields?: Record<string, unknown> };

/** The client directory (clients-module.md): one record per person for the whole chain (D1). */
@Injectable()
export class ClientsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** 100 a page, newest first; `q` searches name and email, and phone digits (§2.6). One statement. */
  async list(query: { q?: string; page?: number; importId?: string }) {
    const page = query.page ?? 1;
    const text = query.q?.trim() || null;
    const like = text ? `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const digits = text?.replace(/\D/g, '') ?? '';
    const phoneLike = digits.length >= 3 ? `%${digits}%` : null;
    const result = await this.pool.query<{ total: number; items: Row[] }>(
      `with f as (
         select c.id, c.created_at from clients c
         where ($1::text is null or c.name ilike $1 or c.email ilike $1 or ($2::text is not null and c.phone like $2))
           and ($3::text is null or c.import_id = $3)
       ),
       p as (select id from f order by created_at desc, id desc limit ${PAGE_SIZE} offset $4)
       select (select count(*)::int from f) as total,
              coalesce((select json_agg(x order by x."createdAt" desc, x.id desc)
                        from (select ${COLUMNS} from clients c ${JOINS} where c.id in (select id from p)) x), '[]') as items`,
      [like, phoneLike, query.importId ?? null, (page - 1) * PAGE_SIZE],
    );
    const { total, items } = result.rows[0]!;
    return {
      items: items.map(toClient),
      total,
      page,
      pageSize: PAGE_SIZE,
      totalPages: Math.ceil(total / PAGE_SIZE),
    };
  }

  async get(id: string): Promise<Client & { paymentCount: number }> {
    const result = await this.pool.query<Row & { paymentCount: number }>(
      `select ${COLUMNS}, (select count(*)::int from payments p where p.client_id = c.id) as "paymentCount"
       from clients c ${JOINS} where c.id = $1`,
      [id],
    );
    const row = result.rows[0];
    if (!row) throw missing();
    return { ...toClient(row), paymentCount: row.paymentCount };
  }

  /** How many payments the given clients have, for the delete warnings (S15). One statement. */
  async paymentCount(ids: string[]): Promise<{ count: number }> {
    const result = await this.pool.query<{ count: number }>(
      'select count(*)::int as count from payments where client_id = any($1::text[])',
      [ids],
    );
    return { count: result.rows[0]!.count };
  }

  /** A client's History tab (§2.3), newest first, 20 a page. */
  async history(id: string, page = 1) {
    const result = await this.pool.query<{
      id: string;
      action: string;
      meta: Record<string, unknown>;
      createdAt: Date;
      actorId: string | null;
      actorName: string | null;
    }>(
      `select l.id::text, l.action, l.meta, l.created_at as "createdAt", l.actor_id as "actorId", a.name as "actorName"
       from client_activity_log l
       left join users a on a.id = l.actor_id
       where l.client_id = $1
       order by l.id desc
       limit ${HISTORY_PAGE + 1} offset $2`,
      [id, (page - 1) * HISTORY_PAGE],
    );
    // Every client has its "created" entry: nothing on the first page means there is no such client.
    if (!result.rows.length && page === 1) throw missing();
    if (!result.rows.length) await this.get(id);
    return {
      items: result.rows.slice(0, HISTORY_PAGE).map((row) => ({
        id: row.id,
        action: row.action,
        meta: row.meta,
        createdAt: row.createdAt.toISOString(),
        actor: row.actorId ? { id: row.actorId, name: row.actorName ?? 'Someone' } : null,
      })),
      page,
      hasMore: result.rows.length > HISTORY_PAGE,
    };
  }

  /** A client typed in by hand, with its history entry. One statement; a duplicate (D2) adds one lookup. */
  async create(actor: Actor, input: Input): Promise<Client> {
    const client = clean(() => cleanClient(input));
    // Where they were added: a staff member's salon, or a salon manager's first; none for admin and cluster managers.
    const salonId = actor.role === 'staff' || actor.role === 'manager' ? (actor.salonIds[0] ?? null) : null;
    const result = await this.pool.query<Row>(
      `with ins as (
         insert into clients (id, name, email, phone, custom_fields, source, salon_id, created_by)
         values ($1, $2, $3, $4, $5::jsonb, 'manual', $6, $7)
         on conflict do nothing
         returning *
       ),
       logged as (
         insert into client_activity_log (client_id, actor_id, action, meta)
         select ins.id, $7, 'created',
                jsonb_build_object('source', 'manual', 'salonId', ins.salon_id,
                                   'salonName', (select name from salons where id = ins.salon_id))
         from ins
       )
       select ${COLUMNS} from ins c ${JOINS}`,
      [randomUUID(), client.name, client.email, client.phone, JSON.stringify(client.customFields), salonId, actor.id],
    );
    const row = result.rows[0];
    if (row) return toClient(row);
    throw await this.duplicateOf(this.pool, client.email, client.phone, null);
  }

  /** Changes any of the fields; `customFields` replaces the whole set. A change that changes nothing writes nothing. */
  async update(actor: Actor, id: string, input: Input): Promise<Client> {
    const db = await this.pool.connect();
    let wanted: { email: string | null; phone: string | null } | null = null;
    try {
      await db.query('begin');
      const locked = await db.query<Row>(`select ${COLUMNS} from clients c ${JOINS} where c.id = $1 for update of c`, [id]);
      const row = locked.rows[0];
      if (!row) throw missing();
      const next = clean(() => {
        const merged = {
          name: input.name === undefined ? row.name : cleanName(input.name),
          email: input.email === undefined ? row.email : cleanEmail(input.email),
          phone: input.phone === undefined ? row.phone : cleanPhone(input.phone),
          customFields: input.customFields === undefined ? row.customFields : cleanCustomFields(input.customFields),
        };
        requireContact(merged);
        return merged;
      });
      const changed = [
        next.name !== row.name && 'name',
        next.phone !== row.phone && 'phone',
        next.email !== row.email && 'email',
        !sameFields(next.customFields, row.customFields) && 'customFields',
      ].filter((field): field is string => Boolean(field));
      if (!changed.length) {
        await db.query('commit');
        return toClient(row);
      }
      wanted = next;
      const result = await db.query<Row>(
        `with upd as (
           update clients set name = $2, email = $3, phone = $4, custom_fields = $5::jsonb, updated_at = now()
           where id = $1
           returning *
         ),
         logged as (
           insert into client_activity_log (client_id, actor_id, action, meta)
           select upd.id, $6, 'updated', jsonb_build_object('changedFields', $7::jsonb) from upd
         )
         select ${COLUMNS} from upd c ${JOINS}`,
        [id, next.name, next.email, next.phone, JSON.stringify(next.customFields), actor.id, JSON.stringify(changed)],
      );
      await db.query('commit');
      return toClient(result.rows[0]!);
    } catch (error) {
      await db.query('rollback');
      if (wanted && isUniqueViolation(error)) throw await this.duplicateOf(this.pool, wanted.email, wanted.phone, id);
      throw error;
    } finally {
      db.release();
    }
  }

  async remove(id: string): Promise<{ id: string }> {
    const result = await this.pool.query('delete from clients where id = $1', [id]);
    if (!result.rowCount) throw missing();
    return { id };
  }

  /** A selection, up to 100 at a time; ids that are already gone are skipped. One statement. */
  async removeMany(ids: string[]): Promise<{ deleted: number }> {
    const result = await this.pool.query('delete from clients where id = any($1::text[])', [ids]);
    return { deleted: result.rowCount ?? 0 };
  }

  /** The 409 for a duplicate email or phone (D2), naming the client that already has it. */
  private async duplicateOf(db: Pool | PoolClient, email: string | null, phone: string | null, exceptId: string | null) {
    const found = await db.query<{ id: string; name: string; sameEmail: boolean }>(
      `select id, name, ($1::text is not null and email = $1) as "sameEmail"
       from clients
       where (($1::text is not null and email = $1) or ($2::text is not null and phone = $2))
         and id is distinct from $3
       order by "sameEmail" desc
       limit 1`,
      [email, phone, exceptId],
    );
    const other = found.rows[0];
    if (!other) return invalid('That client changed while you were saving. Try again.');
    const field = other.sameEmail ? 'email' : 'phone';
    const what = field === 'email' ? 'this email' : 'this phone number';
    return duplicate(`A client with ${what} already exists: ${other.name}.`, { field, clientId: other.id, clientName: other.name });
  }
}

export function toClient(row: Row): Client {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    customFields: row.customFields ?? {},
    source: row.source,
    import: row.importId ? { id: row.importId, name: row.importName ?? 'Import' } : null,
    salon: row.salonId ? { id: row.salonId, name: row.salonName ?? 'Salon' } : null,
    createdBy: row.createdBy ? { id: row.createdBy, name: row.createdByName ?? 'Someone' } : null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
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

function sameFields(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => b[key] === a[key]);
}

function missing() {
  return notFound('That client does not exist.');
}
