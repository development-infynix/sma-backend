import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { InjectDisk, type StorageDisk } from '@nestjs/storage';
import type { Pool, PoolClient } from 'pg';
import type { Actor } from '../auth/actor.js';
import { ErrorCodes, type ErrorCode } from '../common/codes.js';
import { addDays, isDate, todayInKolkata } from '../common/dates.js';
import { assertSalonAccess } from '../common/scope.js';
import { PG_POOL } from '../db/tokens.js';
import { awardDeepCleanPoints, readApplications } from '../points/applications.js';
import { PointsSweeper } from '../points/points.sweeper.js';
import { safeFilename, sniffFile } from '../storage/file-type.js';
import { FILES_DISK } from '../storage/storage.options.js';
import {
  DC_ADMIN_APPROVAL,
  DC_CLUSTER_APPROVAL,
  DC_PHOTOS,
  isOn,
  readDeepCleanSettings,
  saveDeepCleanSettings,
  type DeepCleanSettings,
} from './settings.js';

type PhotoLink = { url: string; name: string };
/** What deep cleans without their own points give now. */
type Rule = { on: boolean; points: number | null };

/** redo: sent back to the salon manager; submitted: waiting for approval. */
export type DeepCleanStatus = 'upcoming' | 'due' | 'overdue' | 'redo' | 'submitted' | 'approved';

export type DeepCleanSummary = {
  id: string;
  salonId: string;
  salonName: string;
  date: string;
  status: DeepCleanStatus;
  /** Whose approval it waits for; null: not waiting. */
  waitingFor: 'cluster' | 'admin' | null;
  /** What each person earns (once approved: what was given); null: none. */
  points: number | null;
  done: number;
  total: number;
  createdBy: string;
  completedAt: string | null;
  completedBy: string | null;
  /** Sent for approval after its date. */
  late: boolean;
  /** False: admin approves alone (no cluster manager, or they do not have this menu). */
  needsCluster: boolean;
  /** False: the cluster manager's approval is final. */
  needsAdmin: boolean;
  clusterApprovedAt: string | null;
  clusterApprovedBy: string | null;
  adminApprovedAt: string | null;
  adminApprovedBy: string | null;
  redoNote: string | null;
  redoBy: string | null;
  canDelete: boolean;
};

export type DeepClean = DeepCleanSummary & {
  notes: string;
  /** A before and an after photo are needed to submit. */
  photosRequired: boolean;
  /** What the photos still need before a submit, in words; null: nothing. */
  photosNeeded: string | null;
  items: Array<{ id: string; text: string; checked: boolean }>;
  /** In the order they were added; short-lived links. */
  photos: Array<{ pair: number; before: PhotoLink | null; after: PhotoLink | null }>;
};

type Row = {
  id: string;
  salon_id: string;
  salon_name: string;
  date: string;
  points: number | null;
  given: number | null;
  done: number;
  total: number;
  created_by: string;
  created_by_name: string;
  completed_at: Date | null;
  completed_by: string | null;
  late: boolean;
  needs_cluster: boolean;
  admin_approval: boolean;
  photos_required: boolean;
  approved: boolean;
  cluster_final: boolean;
  cluster_at: Date | null;
  cluster_by: string | null;
  admin_at: Date | null;
  admin_by: string | null;
  redo_note: string | null;
  redo_by: string | null;
  notes: string;
};

const APPROVED = 'exists (select 1 from deep_clean_approvals f where f.deep_clean_id = d.id and f.final)';
/** A cluster manager without the Deep clean menu, or with their approval switched off, cannot approve: admin then approves alone. */
const NEEDS_CLUSTER = `(s.cluster_id is not null and exists (select 1 from role_menus m where m.role = 'cluster' and m.menu = 'deepclean') and ${isOn(DC_CLUSTER_APPROVAL)})`;
/** Off, the cluster manager's approval is final. */
const ADMIN_ON = isOn(DC_ADMIN_APPROVAL);
const SELECT = `select d.id, d.salon_id, s.name as salon_name, d.date::text as date, d.points, d.created_by, cb.name as created_by_name,
    d.completed_at, pb.name as completed_by, d.redo_note, rb.name as redo_by, d.notes,
    coalesce((d.completed_at at time zone 'Asia/Kolkata')::date > d.date, false) as late,
    (select max(a.points) from point_awards a where a.source = 'deepclean' and a.source_id = d.id) as given,
    (select count(*)::int from deep_clean_items i where i.deep_clean_id = d.id) as total,
    (select count(*)::int from deep_clean_items i where i.deep_clean_id = d.id and i.checked) as done,
    ${NEEDS_CLUSTER} as needs_cluster, ${ADMIN_ON} as admin_approval, ${isOn(DC_PHOTOS)} as photos_required, ${APPROVED} as approved,
    coalesce(ca.final, false) as cluster_final, ca.approved_at as cluster_at, cu.name as cluster_by,
    aa.approved_at as admin_at, au.name as admin_by
  from deep_cleans d
  join salons s on s.id = d.salon_id
  join users cb on cb.id = d.created_by
  left join users pb on pb.id = d.completed_by
  left join users rb on rb.id = d.redo_by
  left join deep_clean_approvals ca on ca.deep_clean_id = d.id and ca.level = 'cluster'
  left join users cu on cu.id = ca.approved_by
  left join deep_clean_approvals aa on aa.deep_clean_id = d.id and aa.level = 'admin'
  left join users au on au.id = aa.approved_by`;

const PAGE = 60;
export const MAX_PAIRS = 20;
export const PHOTO_MAX_BYTES = 4 * 1024 * 1024;
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const fail = (status: HttpStatus, code: ErrorCode, message: string, details?: Record<string, unknown>) =>
  new HttpException({ code, message, ...(details ? { details } : {}) }, status);
const locked = (message: string) => fail(HttpStatus.CONFLICT, ErrorCodes.RECORD_LOCKED, message);
const invalid = (message: string) => fail(HttpStatus.BAD_REQUEST, ErrorCodes.VALIDATION, message);
const forbidden = (message: string) => fail(HttpStatus.FORBIDDEN, ErrorCodes.FORBIDDEN, message);
const gone = () => fail(HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND, 'That deep clean no longer exists.');

/**
 * Deep cleans (deep-clean.md): admin, or a cluster manager with the menu, creates them; the salon's
 * manager ticks, photographs and submits; the cluster manager, then admin, approve. Salons in scope only (BR-01).
 */
@Injectable()
export class DeepCleanService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @InjectDisk(FILES_DISK) private readonly files: StorageDisk,
    private readonly points: PointsSweeper,
  ) {}

  /** Open: everything not approved yet, soonest first. Done: approved ones, newest first, 60 a page. */
  async list(actor: Actor, view: 'open' | 'done' | 'all', page: number): Promise<{ items: DeepCleanSummary[]; hasMore: boolean }> {
    const { deepClean: rule } = await readApplications(this.pool);
    const result = await this.pool.query<Row>(
      view === 'open'
        ? `${SELECT} where d.salon_id = any($1::text[]) and not ${APPROVED} order by d.date, s.name, d.id`
        : `${SELECT} where d.salon_id = any($1::text[]) ${view === 'done' ? `and ${APPROVED}` : ''} order by d.date desc, s.name, d.id limit $2 offset $3`,
      view === 'open' ? [actor.salonIds] : [actor.salonIds, PAGE + 1, (page - 1) * PAGE],
    );
    const hasMore = view !== 'open' && result.rows.length > PAGE;
    const rows = hasMore ? result.rows.slice(0, PAGE) : result.rows;
    return { items: rows.map((row) => this.summary(actor, row, rule)), hasMore };
  }

  get(actor: Actor, id: string): Promise<DeepClean> {
    return this.read(this.pool, actor, id);
  }

  settings(): Promise<DeepCleanSettings> {
    return readDeepCleanSettings(this.pool);
  }

  async saveSettings(input: Parameters<typeof saveDeepCleanSettings>[1]): Promise<DeepCleanSettings> {
    const saved = await this.inTransaction((client) => saveDeepCleanSettings(client, input));
    this.points.requestSweep();
    return saved;
  }

  /** One for each salon, all or none, all with the same items to tick. */
  async create(
    actor: Actor,
    input: { salonIds: string[]; date: string; points: number | null; items: string[] },
  ): Promise<DeepCleanSummary[]> {
    for (const id of input.salonIds) assertSalonAccess(actor, id);
    const today = todayInKolkata();
    if (!isDate(input.date)) throw invalid('Use a real date (YYYY-MM-DD).');
    if (input.date < today) throw invalid('Choose today or a later date.');
    if (input.date > addDays(today, 366)) throw invalid('Choose a date within a year.');
    return this.inTransaction(async (client) => {
      const { deepClean: rule } = await readApplications(client);
      if (input.points !== null && !(rule.on && rule.custom)) throw invalid('Custom points are switched off in Rewards.');
      if (input.points === null && rule.on && !rule.points) {
        throw invalid('No default points are set yet. Set them in Rewards, Applications, or use custom points.');
      }
      const ids: string[] = [];
      for (const salonId of [...input.salonIds].sort()) {
        const id = randomUUID();
        const made = await client.query(
          `insert into deep_cleans (id, salon_id, date, points, created_by) values ($1, $2, $3, $4, $5)
           on conflict (salon_id, date) do nothing`,
          [id, salonId, input.date, input.points, actor.id],
        );
        if (!made.rowCount) {
          const salon = await client.query<{ name: string }>('select name from salons where id = $1', [salonId]);
          throw fail(HttpStatus.CONFLICT, ErrorCodes.CONFLICT, `${salon.rows[0]?.name ?? 'A salon'} already has a deep clean on that date.`);
        }
        await client.query(
          `insert into deep_clean_items (deep_clean_id, item_id, text, sort)
           select $1, gen_random_uuid()::text, x.text, x.sort::int from unnest($2::text[]) with ordinality as x(text, sort)`,
          [id, input.items],
        );
        ids.push(id);
      }
      const rows = await client.query<Row>(`${SELECT} where d.id = any($1::text[]) order by s.name, d.id`, [ids]);
      return rows.rows.map((row) => this.summary(actor, row, rule));
    });
  }

  /** Until it is submitted: admin any, a cluster manager those they created. */
  async remove(actor: Actor, id: string): Promise<{ id: string }> {
    return this.inTransaction(async (client) => {
      const row = await this.lock(client, actor, id);
      if (actor.role !== 'admin' && row.created_by !== actor.id) throw forbidden('Only admin or whoever created it can delete it.');
      if (row.completed_at) throw locked('It is already submitted, so it cannot be deleted.');
      await client.query('delete from deep_cleans where id = $1', [id]);
      return { id };
    });
  }

  async tick(actor: Actor, id: string, items: Array<{ id: string; checked: boolean }>): Promise<DeepClean> {
    return this.inTransaction(async (client) => {
      await this.lockToFill(client, actor, id);
      const updated = await client.query(
        `update deep_clean_items i set checked = x.checked
         from unnest($2::text[], $3::boolean[]) as x(item_id, checked)
         where i.deep_clean_id = $1 and i.item_id = x.item_id`,
        [id, items.map((item) => item.id), items.map((item) => item.checked)],
      );
      if (updated.rowCount !== items.length) {
        throw fail(HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND, 'Some items are not on this deep clean. Reload it.');
      }
      return this.read(client, actor, id);
    });
  }

  /** A pair's before or after photo; a new one replaces it, and a new pair number starts a pair. */
  async photo(actor: Actor, id: string, pair: number, side: 'before' | 'after', input: { buffer: Buffer; filename: string }): Promise<DeepClean> {
    const check = async (client: PoolClient) => {
      await this.lockToFill(client, actor, id);
      const others = await client.query<{ count: number }>(
        'select count(distinct pair)::int as count from deep_clean_photos where deep_clean_id = $1 and pair <> $2',
        [id, pair],
      );
      if (others.rows[0]!.count >= MAX_PAIRS) throw invalid(`Add at most ${MAX_PAIRS} before and after pairs.`);
    };
    // Checked before anything is stored, and again when it is saved.
    await this.inTransaction(check);
    const detected = sniffFile(input.buffer, input.filename);
    if (!detected || !PHOTO_TYPES.has(detected.contentType)) {
      throw fail(HttpStatus.UNSUPPORTED_MEDIA_TYPE, ErrorCodes.INVALID_IMAGE, 'Use a JPEG, PNG or WebP photo.');
    }
    const key = `deepclean/${id}/${side}-${randomUUID()}.${detected.extension}`;
    const name = safeFilename(input.filename);
    await this.files.put(key, input.buffer, {
      contentType: detected.contentType,
      contentLength: input.buffer.length,
      contentDisposition: `inline; filename="${name}"`,
      metadata: { originalname: name },
    });
    return this.inTransaction(async (client) => {
      await check(client);
      await client.query(
        `insert into deep_clean_photos (deep_clean_id, pair, side, key, name) values ($1, $2, $3, $4, $5)
         on conflict (deep_clean_id, pair, side) do update set key = excluded.key, name = excluded.name, created_at = now()`,
        [id, pair, side, key, name],
      );
      return this.read(client, actor, id);
    });
  }

  /** Takes a pair out, both photos; their files are kept. */
  async removePair(actor: Actor, id: string, pair: number): Promise<DeepClean> {
    return this.inTransaction(async (client) => {
      await this.lockToFill(client, actor, id);
      await client.query('delete from deep_clean_photos where deep_clean_id = $1 and pair = $2', [id, pair]);
      return this.read(client, actor, id);
    });
  }

  /** While photos are required: a full pair, none half done, and after a redo a new after photo. */
  private async photosNeeded(client: Pool | PoolClient, id: string): Promise<string | null> {
    const result = await client.query<{ required: boolean; photos: number; half: boolean; fresh: boolean }>(
      `select ${isOn(DC_PHOTOS)} as required, count(p.side)::int as photos,
              count(p.side) <> 2 * count(distinct p.pair) as half,
              d.redo_at is null or coalesce(bool_or(p.side = 'after' and p.created_at > d.redo_at), false) as fresh
       from deep_cleans d left join deep_clean_photos p on p.deep_clean_id = d.id
       where d.id = $1 group by d.id, d.redo_at`,
      [id],
    );
    const { required, photos, half, fresh } = result.rows[0]!;
    if (!required) return null;
    if (!photos) return 'Add a before and an after photo.';
    if (half) return 'Each pair needs both its before and its after photo.';
    return fresh ? null : 'Add a new after photo, as a redo was asked for.';
  }

  /** Every item ticked, and the photos in while they are required: sent for approval, then locked. */
  async submit(actor: Actor, id: string, notes: string): Promise<DeepClean> {
    return this.inTransaction(async (client) => {
      await this.lockToFill(client, actor, id);
      const left = await client.query<{ missing: number }>(
        'select count(*) filter (where not checked)::int as missing from deep_clean_items where deep_clean_id = $1',
        [id],
      );
      const { missing } = left.rows[0]!;
      if (missing) throw fail(HttpStatus.CONFLICT, ErrorCodes.DC_INCOMPLETE, `Tick every item first (${missing} left).`, { missing });
      const photos = await this.photosNeeded(client, id);
      if (photos) throw fail(HttpStatus.CONFLICT, ErrorCodes.DC_INCOMPLETE, photos);
      await client.query('update deep_cleans set completed_at = now(), completed_by = $2, notes = $3 where id = $1', [id, actor.id, notes]);
      return this.read(client, actor, id);
    });
  }

  /** The cluster manager, then admin; the last one needed gives the points (points.md). */
  async approve(actor: Actor, id: string): Promise<DeepClean> {
    const saved = await this.inTransaction(async (client) => {
      const { level, adminApproval } = await this.turn(client, actor, id);
      const final = level === 'admin' || !adminApproval;
      await client.query('insert into deep_clean_approvals (deep_clean_id, level, approved_by, final) values ($1, $2, $3, $4)', [
        id,
        level,
        actor.id,
        final,
      ]);
      if (final) await awardDeepCleanPoints(client, id);
      return this.read(client, actor, id);
    });
    this.points.requestSweep();
    return saved;
  }

  /**
   * Whoever's turn it is sends it back instead, with a note. Ticks and photos stay; the salon manager adds a new
   * after photo (while photos are required) and submits again; then every approval is needed again.
   */
  async redo(actor: Actor, id: string, note: string): Promise<DeepClean> {
    return this.inTransaction(async (client) => {
      await this.turn(client, actor, id);
      await client.query('delete from deep_clean_approvals where deep_clean_id = $1', [id]);
      await client.query(
        `update deep_cleans set completed_at = null, completed_by = null,
                redo_note = $2, redo_by = $3, redo_at = now() where id = $1`,
        [id, note, actor.id],
      );
      return this.read(client, actor, id);
    });
  }

  /** Locks it: 404 when it is gone, 403 outside the caller's salons. */
  private async lock(client: PoolClient, actor: Actor, id: string) {
    const found = await client.query<{
      salon_id: string;
      date: string;
      created_by: string;
      completed_at: Date | null;
    }>(
      'select salon_id, date::text as date, created_by, completed_at from deep_cleans where id = $1 for update',
      [id],
    );
    const row = found.rows[0];
    if (!row) throw gone();
    assertSalonAccess(actor, row.salon_id);
    return row;
  }

  /** Only the salon's manager, from its date on, until it is submitted. */
  private async lockToFill(client: PoolClient, actor: Actor, id: string) {
    const row = await this.lock(client, actor, id);
    if (actor.role !== 'manager') throw forbidden("Only the salon's manager fills in a deep clean.");
    if (row.date > todayInKolkata()) throw locked('It opens on its date.');
    if (row.completed_at) throw locked('It is already submitted.');
    return row;
  }

  /** The caller's level, once a submitted deep clean waits for them. */
  private async turn(client: PoolClient, actor: Actor, id: string): Promise<{ level: 'cluster' | 'admin'; adminApproval: boolean }> {
    if (actor.role !== 'cluster' && actor.role !== 'admin') throw forbidden('Only the cluster manager or admin approves a deep clean.');
    const row = await this.lock(client, actor, id);
    if (!row.completed_at) throw fail(HttpStatus.CONFLICT, ErrorCodes.DC_INCOMPLETE, 'The salon manager has not submitted it yet.');
    const state = await client.query<{ needs_cluster: boolean; admin_approval: boolean; levels: string[]; approved: boolean }>(
      `select ${NEEDS_CLUSTER} as needs_cluster, ${ADMIN_ON} as admin_approval, ${APPROVED} as approved,
              array(select level from deep_clean_approvals x where x.deep_clean_id = d.id) as levels
       from deep_cleans d join salons s on s.id = d.salon_id where d.id = $1`,
      [id],
    );
    const { needs_cluster: needsCluster, admin_approval: adminApproval, levels, approved } = state.rows[0]!;
    if (approved) throw locked('It is already approved.');
    if (actor.role === 'cluster') {
      if (levels.includes('cluster')) throw locked('You already approved it; admin decides now.');
      if (!needsCluster) throw forbidden('Cluster manager approval is off: admin approves, and you can only view.');
      return { level: 'cluster', adminApproval };
    }
    if (needsCluster && !levels.includes('cluster')) throw forbidden('The cluster manager decides first.');
    return { level: 'admin', adminApproval };
  }

  private async read(client: Pool | PoolClient, actor: Actor, id: string): Promise<DeepClean> {
    const found = await client.query<Row>(`${SELECT} where d.id = $1`, [id]);
    const row = found.rows[0];
    if (!row) throw gone();
    assertSalonAccess(actor, row.salon_id);
    const items = await client.query<DeepClean['items'][number]>(
      'select item_id as id, text, checked from deep_clean_items where deep_clean_id = $1 order by sort, item_id',
      [id],
    );
    const { deepClean: rule } = await readApplications(client);
    const stored = await client.query<{ pair: number; side: 'before' | 'after'; key: string; name: string }>(
      'select pair, side, key, name from deep_clean_photos where deep_clean_id = $1 order by pair',
      [id],
    );
    const pairs = new Map<number, DeepClean['photos'][number]>();
    for (const { pair, side, key, name } of stored.rows) {
      const shown = pairs.get(pair) ?? { pair, before: null, after: null };
      shown[side] = { url: await this.files.signedUrl(key, { expiresIn: '15m', filename: name, disposition: 'inline' }), name };
      pairs.set(pair, shown);
    }
    const photosNeeded = await this.photosNeeded(client, id);
    return {
      ...this.summary(actor, row, rule),
      notes: row.notes,
      photosRequired: row.photos_required,
      photosNeeded,
      items: items.rows,
      photos: [...pairs.values()],
    };
  }

  private summary(actor: Actor, row: Row, rule: Rule): DeepCleanSummary {
    const today = todayInKolkata();
    const status: DeepCleanStatus = row.approved
      ? 'approved'
      : row.completed_at
        ? 'submitted'
        : row.redo_note
          ? 'redo'
          : row.date > today
            ? 'upcoming'
            : row.date === today
              ? 'due'
              : 'overdue';
    return {
      id: row.id,
      salonId: row.salon_id,
      salonName: row.salon_name,
      date: row.date,
      status,
      waitingFor: status !== 'submitted' ? null : row.needs_cluster && !row.cluster_at ? 'cluster' : 'admin',
      points: row.approved ? row.given : rule.on ? (row.points ?? rule.points) : null,
      done: row.done,
      total: row.total,
      createdBy: row.created_by_name,
      completedAt: row.completed_at?.toISOString() ?? null,
      completedBy: row.completed_by,
      late: row.late,
      // Once approved, only the levels that did it.
      needsCluster: row.cluster_at !== null || (!row.approved && row.needs_cluster),
      needsAdmin: row.admin_at !== null || (!row.cluster_final && (row.admin_approval || !row.needs_cluster)),
      clusterApprovedAt: row.cluster_at?.toISOString() ?? null,
      clusterApprovedBy: row.cluster_by,
      adminApprovedAt: row.admin_at?.toISOString() ?? null,
      adminApprovedBy: row.admin_by,
      redoNote: row.redo_note,
      redoBy: row.redo_by,
      canDelete: !row.completed_at && (actor.role === 'admin' || (actor.role === 'cluster' && row.created_by === actor.id)),
    };
  }

  private async inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const result = await work(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }
}
