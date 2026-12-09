import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type { Actor } from '../auth/actor.js';
import { PG_POOL } from '../db/tokens.js';
import { BATCH_SIZE } from './clients.dto.js';
import { CleanError, cleanClient, type CleanClient } from './clean.js';
import { invalid, iso, notFound, transition } from './errors.js';

export type ClientImport = {
  id: string;
  name: string;
  fileName: string;
  status: 'processing' | 'completed' | 'failed';
  rowCount: number;
  addedCount: number;
  duplicateCount: number;
  skippedCount: number;
  /** The clients still linked to it, counted now. */
  clientCount: number;
  /** The payments recorded for them; deleting the import's clients deletes these too (S15). */
  paymentCount: number;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
};

type Row = Omit<ClientImport, 'createdBy' | 'createdAt' | 'updatedAt'> & {
  createdById: string | null;
  createdByName: string | null;
  createdAt: Date;
  updatedAt: Date;
};

const COLUMNS = `i.id, i.name, i.file_name as "fileName", i.status, i.row_count as "rowCount",
       i.added_count as "addedCount", i.duplicate_count as "duplicateCount", i.skipped_count as "skippedCount",
       (select count(*)::int from clients c where c.import_id = i.id) as "clientCount",
       (select count(*)::int from payments p join clients c on c.id = p.client_id where c.import_id = i.id) as "paymentCount",
       i.created_by as "createdById", u.name as "createdByName", i.created_at as "createdAt", i.updated_at as "updatedAt"`;
const JOINS = 'left join users u on u.id = i.created_by';

/** Spreadsheet imports (clients-module.md §2.4): the browser reads the file and sends rows 100 at a time. */
@Injectable()
export class ClientImportsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** Every import, newest first, with its live client count. */
  async list(): Promise<ClientImport[]> {
    const result = await this.pool.query<Row>(`select ${COLUMNS} from client_imports i ${JOINS} order by i.created_at desc, i.id desc`);
    return result.rows.map(toImport);
  }

  async create(actor: Actor, input: { name: string; fileName: string; rowCount: number }): Promise<ClientImport> {
    const name = input.name.trim();
    const fileName = input.fileName.trim();
    if (!name) throw invalid('Give the import a name.');
    if (!fileName) throw invalid('The file needs a name.');
    const result = await this.pool.query<Row>(
      `with i as (
         insert into client_imports (id, name, file_name, row_count, created_by)
         values ($1, $2, $3, $4, $5)
         returning *
       )
       select ${COLUMNS} from i ${JOINS}`,
      [randomUUID(), name, fileName, input.rowCount, actor.id],
    );
    return toImport(result.rows[0]!);
  }

  /**
   * One batch of up to 100 rows (§2.4). A row that cannot be cleaned is skipped; one whose email or
   * phone is already a client, or repeats an earlier row, is a duplicate. Begin, lock, one insert with
   * its history and the counters, commit.
   */
  async addBatch(actor: Actor, id: string, rows: Array<Record<string, unknown>>) {
    if (rows.length > BATCH_SIZE) throw invalid(`Send at most ${BATCH_SIZE} rows at a time.`);
    let skipped = 0;
    let repeated = 0;
    const emails = new Set<string>();
    const phones = new Set<string>();
    const valid: CleanClient[] = [];
    for (const row of rows) {
      let client: CleanClient;
      try {
        client = cleanClient(row);
      } catch (error) {
        if (!(error instanceof CleanError)) throw error;
        skipped += 1;
        continue;
      }
      if ((client.email && emails.has(client.email)) || (client.phone && phones.has(client.phone))) {
        repeated += 1;
        continue;
      }
      if (client.email) emails.add(client.email);
      if (client.phone) phones.add(client.phone);
      valid.push(client);
    }

    const db = await this.pool.connect();
    try {
      await db.query('begin');
      const locked = await db.query<{ status: string; name: string }>(
        'select status, name from client_imports where id = $1 for update',
        [id],
      );
      const target = locked.rows[0];
      if (!target) throw missing();
      if (target.status !== 'processing') throw transition('This import is finished. Start a new import to add more rows.');
      const records = valid.map((client) => ({
        id: randomUUID(),
        name: client.name,
        email: client.email,
        phone: client.phone,
        custom_fields: client.customFields,
      }));
      const result = await db.query<{ added: number }>(
        `with input as (
           select * from json_to_recordset($2::json) as x(id text, name text, email text, phone text, custom_fields jsonb)
         ),
         ins as (
           insert into clients (id, name, email, phone, custom_fields, source, import_id, created_by)
           select id, name, email, phone, custom_fields, 'imported', $1, $3 from input
           on conflict do nothing
           returning id
         ),
         logged as (
           insert into client_activity_log (client_id, actor_id, action, meta)
           select ins.id, $3, 'created', jsonb_build_object('source', 'imported', 'importId', $1::text, 'importName', $4::text)
           from ins
         ),
         counted as (
           update client_imports
           set added_count = added_count + (select count(*) from ins),
               duplicate_count = duplicate_count + $5 + ((select count(*) from input) - (select count(*) from ins)),
               skipped_count = skipped_count + $6,
               updated_at = now()
           where id = $1
         )
         select count(*)::int as added from ins`,
        [id, JSON.stringify(records), actor.id, target.name, repeated, skipped],
      );
      await db.query('commit');
      const added = result.rows[0]!.added;
      return { added, duplicates: repeated + records.length - added, skipped };
    } catch (error) {
      await db.query('rollback');
      throw error;
    } finally {
      db.release();
    }
  }

  /** `processing` → `completed` or `failed`. */
  async finish(id: string, status: 'completed' | 'failed'): Promise<ClientImport> {
    const result = await this.pool.query<Row>(
      `with i as (
         update client_imports set status = $2, updated_at = now()
         where id = $1 and status = 'processing'
         returning *
       )
       select ${COLUMNS} from i ${JOINS}`,
      [id, status],
    );
    const row = result.rows[0];
    if (row) return toImport(row);
    await this.get(id);
    throw transition('This import is already finished.');
  }

  /** Deletes up to 100 of the import's clients; repeat until `remaining` is 0. One statement. */
  async removeClients(id: string): Promise<{ deleted: number; remaining: number }> {
    const result = await this.pool.query<{ found: boolean; deleted: number; remaining: number }>(
      `with del as (
         delete from clients
         where id in (select id from clients where import_id = $1 order by id limit ${BATCH_SIZE})
         returning 1
       )
       select exists (select 1 from client_imports where id = $1) as found,
              (select count(*)::int from del) as deleted,
              (select count(*)::int from clients where import_id = $1) - (select count(*)::int from del) as remaining`,
      [id],
    );
    const row = result.rows[0]!;
    if (!row.found) throw missing();
    return { deleted: row.deleted, remaining: row.remaining };
  }

  /** The import record itself, once it has no clients left (§2.4). */
  async remove(id: string): Promise<{ id: string }> {
    const result = await this.pool.query(
      `delete from client_imports i
       where i.id = $1 and not exists (select 1 from clients c where c.import_id = i.id)`,
      [id],
    );
    if (result.rowCount) return { id };
    await this.get(id);
    throw transition('Delete this import’s clients first.');
  }

  private async get(id: string): Promise<ClientImport> {
    const result = await this.pool.query<Row>(`select ${COLUMNS} from client_imports i ${JOINS} where i.id = $1`, [id]);
    const row = result.rows[0];
    if (!row) throw missing();
    return toImport(row);
  }
}

function toImport(row: Row): ClientImport {
  return {
    id: row.id,
    name: row.name,
    fileName: row.fileName,
    status: row.status,
    rowCount: row.rowCount,
    addedCount: row.addedCount,
    duplicateCount: row.duplicateCount,
    skippedCount: row.skippedCount,
    clientCount: row.clientCount,
    paymentCount: row.paymentCount,
    createdBy: row.createdById ? { id: row.createdById, name: row.createdByName ?? 'Someone' } : null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function missing() {
  return notFound('That import does not exist.');
}
