import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDisk, type StorageDisk } from '@nestjs/storage';
import type { Pool, PoolClient } from 'pg';
import type { Actor, Role } from '../auth/actor.js';
import { ErrorCodes, type ErrorCode } from '../common/codes.js';
import { addDays, daysBetween, isDate, todayInKolkata } from '../common/dates.js';
import { assertSalonAccess } from '../common/scope.js';
import type { EntryPhoto } from '../db/schema/contests.js';
import { PG_POOL } from '../db/tokens.js';
import { readContestRule } from '../points/applications.js';
import { awardContestPoints } from '../points/contests-award.js';
import { SettingsLogService } from '../settings-log/settings-log.service.js';
import { safeFilename, sniffFile } from '../storage/file-type.js';
import { FILES_DISK } from '../storage/storage.options.js';
import type { ContestDto } from './contests.dto.js';
import {
  admits,
  eligibleDays,
  pocketsFor,
  statusOf,
  weekdayOf,
  type ContestStatus,
  type EntryStatus,
  type Kind,
  type Period,
  type Pocket,
  type Rules,
} from './pockets.js';
import { CONTEST_SETTINGS, readContestSettings, saveContestSettings, type ContestSettings } from './settings.js';

export type ContestSummary = {
  id: string;
  title: string;
  kind: Kind;
  item: string;
  /** For each participant, in each period. */
  targetQty: number;
  period: Period;
  days: number[];
  startDate: string;
  endDate: string;
  description: string;
  status: ContestStatus;
  /** What reaching the target gives now; null: nothing. */
  points: number | null;
  /** As saved: its own (0 for none), or null for the default. */
  ownPoints: number | null;
  /** The salons it is limited to; none: every salon. */
  salonIds: string[];
  /** Those of them the reader may see. */
  salonNames: string[];
  createdBy: string;
  canManage: boolean;
  /** Not checked yet: at the reader's salons, or for a participant their own. */
  waiting: number;
  /** The reader's own count now; null: they do not take part. */
  mine: Pocket | null;
};

export type ContestPerson = { userId: string; name: string; role: Role; salonId: string; salonName: string };
/** `earned`: the points that pocket has given. */
export type ContestParticipant = ContestPerson & { pockets: Array<Pocket & { earned: number | null }> };

export type ContestEntry = {
  id: string;
  userId: string;
  userName: string;
  salonName: string;
  /** Set when someone else sent it in for them. */
  submittedBy: string | null;
  date: string;
  qty: number;
  note: string;
  status: EntryStatus;
  verifiedBy: string | null;
  verifiedAt: string | null;
  /** Short-lived links. */
  photos: Array<{ url: string; name: string }>;
  canDelete: boolean;
};

export type Contest = ContestSummary & {
  /** Admin and cluster managers: everyone at their salons. Others: themselves, and those they may submit for. */
  participants: ContestParticipant[];
  /** Waiting ones first, then newest; at most 300. */
  entries: ContestEntry[];
  /** What the reader may send in now: for whom, and for which days. */
  submit: { people: ContestPerson[]; days: string[]; photoRequired: boolean; billRequired: boolean };
};

export type MyContests = { month: string; points: number; hits: number; waiting: number };

type Row = {
  id: string;
  title: string;
  kind: Kind;
  item: string;
  target_qty: number;
  period: Period;
  days: string;
  start_date: string;
  end_date: string;
  points: number | null;
  description: string;
  active: boolean;
  created_by: string;
  created_by_name: string;
  salon_ids: string[];
  salon_names: string[];
  waiting: number;
  in_scope: boolean;
};
type EntryRow = { contest_id: string; salon_id: string; user_id: string; date: string; qty: number; status: EntryStatus };

const PAGE = 60;
const MAX_ENTRIES = 300;
export const MAX_PHOTOS = 3;
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const fail = (status: HttpStatus, code: ErrorCode, message: string) => new HttpException({ code, message }, status);
const invalid = (message: string) => fail(HttpStatus.BAD_REQUEST, ErrorCodes.VALIDATION, message);
const conflict = (message: string) => fail(HttpStatus.CONFLICT, ErrorCodes.CONFLICT, message);
const locked = (message: string) => fail(HttpStatus.CONFLICT, ErrorCodes.RECORD_LOCKED, message);
const forbidden = (message: string) => fail(HttpStatus.FORBIDDEN, ErrorCodes.FORBIDDEN, message);
const gone = () => fail(HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND, 'That contest no longer exists.');

const organises = (actor: Actor) => actor.role === 'admin' || actor.role === 'cluster';

const runsAt = (salons: string) => `(not exists (select 1 from contest_salons x where x.contest_id = c.id)
  or exists (select 1 from contest_salons x where x.contest_id = c.id and x.salon_id = any(${salons}::text[])))`;
/** It runs at one of the reader's salons; someone with no salon has none. */
const IN_SCOPE = `(cardinality($1::text[]) > 0 and ${runsAt('$1')})`;
/** $1: the reader's salons, $2: the reader, $3: they organise contests. */
const SELECT = `select c.id, c.title, c.kind, c.item, c.target_qty, c.period, c.days, c.start_date::text as start_date, c.end_date::text as end_date,
    c.points, c.description, c.active, c.created_by, cb.name as created_by_name, ${IN_SCOPE} as in_scope,
    array(select x.salon_id from contest_salons x where x.contest_id = c.id order by x.salon_id) as salon_ids,
    array(select s.name from contest_salons x join salons s on s.id = x.salon_id
          where x.contest_id = c.id and s.id = any($1::text[]) order by s.name) as salon_names,
    (select count(*)::int from contest_entries e where e.contest_id = c.id and e.status = 'pending'
       and (case when $3::boolean then e.salon_id = any($1::text[]) else e.user_id = $2::text end)) as waiting
  from contests c join users cb on cb.id = c.created_by`;

/**
 * Contests (docs/contests.md): admin, or a cluster manager for their salons, runs them; staff, and salon managers
 * in product contests, send in their own work; the cluster manager or admin checks each entry once.
 * Who takes part, their progress and a contest's status are worked out when read.
 */
@Injectable()
export class ContestsService {
  private readonly logger = new Logger(ContestsService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @InjectDisk(FILES_DISK) private readonly files: StorageDisk,
    private readonly log: SettingsLogService,
  ) {}

  /** Live: running now or still to come, soonest first. All: newest first, 60 a page. */
  async list(actor: Actor, view: 'live' | 'all', page: number): Promise<{ items: ContestSummary[]; hasMore: boolean }> {
    const today = todayInKolkata();
    const reader = [actor.salonIds, actor.id, organises(actor)];
    const [rule, found] = await Promise.all([
      readContestRule(this.pool),
      view === 'live'
        ? this.pool.query<Row>(`${SELECT} where ${IN_SCOPE} and c.active and c.end_date >= $4::date order by c.start_date, c.title, c.id`, [...reader, today])
        : this.pool.query<Row>(`${SELECT} where ${IN_SCOPE} order by c.start_date desc, c.title, c.id limit $4 offset $5`, [
            ...reader,
            PAGE + 1,
            (page - 1) * PAGE,
          ]),
    ]);
    const hasMore = view === 'all' && found.rows.length > PAGE;
    const rows = hasMore ? found.rows.slice(0, PAGE) : found.rows;
    const own = organises(actor)
      ? []
      : (
          await this.pool.query<EntryRow>(
            `select contest_id, salon_id, user_id, date::text as date, qty, status from contest_entries
             where user_id = $1 and contest_id = any($2::text[])`,
            [actor.id, rows.map((row) => row.id)],
          )
        ).rows;
    return { items: rows.map((row) => this.summary(actor, row, rule, own.filter((entry) => entry.contest_id === row.id), today)), hasMore };
  }

  get(actor: Actor, id: string): Promise<Contest> {
    return this.read(this.pool, actor, id);
  }

  /** The reader's own month: points contests gave, targets hit, and what still waits to be checked. */
  async mine(actor: Actor, monthParam?: string): Promise<MyContests> {
    const month = monthParam ?? todayInKolkata().slice(0, 7);
    const result = await this.pool.query<Omit<MyContests, 'month'>>(
      `select coalesce(sum(a.points), 0)::int as points, count(a.id)::int as hits,
              (select count(*)::int from contest_entries e where e.user_id = $1 and e.status = 'pending') as waiting
       from point_awards a
       where a.user_id = $1 and a.source = 'contest'
         and a.earned_on >= $2::date and a.earned_on < ($2::date + interval '1 month')::date`,
      [actor.id, `${month}-01`],
    );
    return { month, ...result.rows[0]! };
  }

  settings(): Promise<ContestSettings> {
    return readContestSettings(this.pool);
  }

  saveSettings(actor: Actor, input: ContestSettings): Promise<ContestSettings> {
    return this.inTransaction(async (client) => {
      const before = await readContestSettings(client);
      const changes = CONTEST_SETTINGS.filter((name) => before[name] !== input[name]).map((name) => ({
        field: name,
        from: before[name] ? 'on' : 'off',
        to: input[name] ? 'on' : 'off',
      }));
      if (changes.length) {
        await saveContestSettings(client, input);
        await this.log.record(client, actor, { action: 'contest_settings_changed', changes });
      }
      return readContestSettings(client);
    });
  }

  async create(actor: Actor, input: ContestDto): Promise<Contest> {
    this.check(actor, input);
    if (input.endDate < todayInKolkata()) throw invalid('A new contest cannot already be over.');
    return this.inTransaction(async (client) => {
      const id = randomUUID();
      await client.query(
        `insert into contests (id, title, kind, item, target_qty, period, days, start_date, end_date, points, description, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [id, ...this.columns(input), actor.id],
      );
      await this.saveSalons(client, id, input.salonIds);
      return this.read(client, actor, id);
    });
  }

  /** What has been sent in must still fit: the same kind and period, its dates inside, its salons kept. */
  async edit(actor: Actor, id: string, input: ContestDto): Promise<Contest> {
    this.check(actor, input);
    return this.inTransaction(async (client) => {
      const row = await this.lockToManage(client, actor, id);
      if (!row.active) throw locked('It has ended, so it cannot be changed.');
      if (input.endDate !== row.end_date && input.endDate < todayInKolkata()) throw invalid('To stop it now, end the contest.');
      const used = await client.query<{ first: string | null; last: string | null; salons: string[] }>(
        `select min(date)::text as first, max(date)::text as last, coalesce(array_agg(distinct salon_id), '{}') as salons
         from contest_entries where contest_id = $1`,
        [id],
      );
      const { first, last, salons } = used.rows[0]!;
      if (first && last) {
        if (input.kind !== row.kind || input.period !== row.period) {
          throw conflict('Work has been sent in, so product or service, and weekly or whole contest, cannot change.');
        }
        if (input.startDate > first || input.endDate < last) throw conflict(`Work has been sent in from ${first} to ${last}: the dates must include it.`);
        if (input.salonIds.length && salons.some((salon) => !input.salonIds.includes(salon))) {
          throw conflict('Work has been sent in from a salon you took out. Keep that salon.');
        }
      }
      await client.query(
        `update contests set title = $2, kind = $3, item = $4, target_qty = $5, period = $6, days = $7,
                start_date = $8, end_date = $9, points = $10, description = $11 where id = $1`,
        [id, ...this.columns(input)],
      );
      await client.query('delete from contest_salons where contest_id = $1', [id]);
      await this.saveSalons(client, id, input.salonIds);
      // A lower target may already be reached.
      await awardContestPoints(client, id);
      return this.read(client, actor, id);
    });
  }

  /** Stops it early; every entry stays and can still be checked. */
  end(actor: Actor, id: string): Promise<Contest> {
    return this.inTransaction(async (client) => {
      const row = await this.lockToManage(client, actor, id);
      const status = statusOf(this.rules(row), todayInKolkata());
      if (status === 'ended' || status === 'finished') throw locked('It is already over.');
      await client.query('update contests set active = false where id = $1', [id]);
      return this.read(client, actor, id);
    });
  }

  /** With everything sent in; points already given stay. */
  async remove(actor: Actor, id: string): Promise<{ id: string }> {
    const keys = await this.inTransaction(async (client) => {
      await this.lockToManage(client, actor, id);
      const sent = await client.query<{ photos: EntryPhoto[] }>('select photos from contest_entries where contest_id = $1', [id]);
      await client.query('delete from contests where id = $1', [id]);
      return sent.rows.flatMap((row) => row.photos.map((photo) => photo.key));
    });
    await this.deleteFiles(keys);
    return { id };
  }

  /** Sends in work: the caller's own, or for someone else where admin allows it. */
  async submit(
    actor: Actor,
    id: string,
    input: { userId?: string; date: string; qty: number; note: string },
    files: Array<{ buffer: Buffer; filename: string }>,
  ): Promise<Contest> {
    if (!isDate(input.date)) throw invalid('Use a real date (YYYY-MM-DD).');
    if (!Number.isInteger(input.qty) || input.qty < 1 || input.qty > 50) throw invalid('The quantity is a whole number from 1 to 50.');
    if (input.note.length > 200) throw invalid('The bill number or note is at most 200 characters.');
    // Checked before anything is stored, and again when it is saved.
    await this.inTransaction((client) => this.checkSubmission(client, actor, id, input, files.length));
    const entryId = randomUUID();
    const proofs = files.map(({ buffer, filename }) => {
      const detected = sniffFile(buffer, filename);
      if (!detected || !PHOTO_TYPES.has(detected.contentType)) {
        throw fail(HttpStatus.UNSUPPORTED_MEDIA_TYPE, ErrorCodes.INVALID_IMAGE, 'Use JPEG, PNG or WebP photos.');
      }
      const photo: EntryPhoto = {
        key: `contests/${id}/${entryId}/${randomUUID()}.${detected.extension}`,
        name: safeFilename(filename),
        contentType: detected.contentType,
      };
      return { photo, buffer };
    });
    try {
      for (const { photo, buffer } of proofs) {
        await this.files.put(photo.key, buffer, {
          contentType: photo.contentType,
          contentLength: buffer.length,
          contentDisposition: `inline; filename="${photo.name}"`,
          metadata: { originalname: photo.name },
        });
      }
      return await this.inTransaction(async (client) => {
        const person = await this.checkSubmission(client, actor, id, input, files.length);
        await client.query(
          `insert into contest_entries (id, contest_id, salon_id, user_id, submitted_by, date, qty, note, photos)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [entryId, id, person.salonId, person.userId, actor.id, input.date, input.qty, input.note, JSON.stringify(proofs.map((proof) => proof.photo))],
        );
        return this.read(client, actor, id);
      });
    } catch (error) {
      await this.deleteFiles(proofs.map((proof) => proof.photo.key));
      throw error;
    }
  }

  /** While it waits: whoever it is for or sent it in, or admin. Admin also a rejected one; a verified one stays. */
  async removeEntry(actor: Actor, entryId: string): Promise<Contest> {
    const { contest, keys } = await this.inTransaction(async (client) => {
      const entry = await this.lockEntry(client, actor, entryId);
      if (actor.role !== 'admin' && entry.user_id !== actor.id && entry.submitted_by !== actor.id) {
        throw forbidden('Only whoever sent it in, or admin, can remove it.');
      }
      if (entry.status === 'verified') throw locked('It is already verified, so it stays.');
      if (entry.status === 'rejected' && actor.role !== 'admin') throw locked('It was already rejected, so only admin can remove it.');
      await client.query('delete from contest_entries where id = $1', [entryId]);
      return { contest: await this.read(client, actor, entry.contest_id), keys: entry.photos.map((photo) => photo.key) };
    });
    await this.deleteFiles(keys);
    return contest;
  }

  /** Once, for good; a target it completes gives its points. */
  decide(actor: Actor, entryId: string, decision: 'verified' | 'rejected'): Promise<Contest> {
    return this.inTransaction(async (client) => {
      const entry = await this.lockEntry(client, actor, entryId);
      if (entry.status !== 'pending') throw locked(`It was already ${entry.status}.`);
      await client.query('update contest_entries set status = $2, verified_by = $3, verified_at = now() where id = $1', [entryId, decision, actor.id]);
      if (decision === 'verified') await awardContestPoints(client, entry.contest_id);
      return this.read(client, actor, entry.contest_id);
    });
  }

  /** Every one still waiting at the caller's salons. */
  verifyAll(actor: Actor, id: string): Promise<{ changed: number }> {
    return this.inTransaction(async (client) => {
      await this.lock(client, actor, id, 'update');
      const updated = await client.query(
        `update contest_entries set status = 'verified', verified_by = $2, verified_at = now()
         where contest_id = $1 and status = 'pending' and salon_id = any($3::text[])`,
        [id, actor.id, actor.salonIds],
      );
      if (updated.rowCount) await awardContestPoints(client, id);
      return { changed: updated.rowCount ?? 0 };
    });
  }

  private check(actor: Actor, input: ContestDto): void {
    for (const salon of input.salonIds) assertSalonAccess(actor, salon);
    if (actor.role !== 'admin' && !input.salonIds.length) throw invalid('Choose at least one salon.');
    if (!isDate(input.startDate) || !isDate(input.endDate)) throw invalid('Use a real date (YYYY-MM-DD).');
    if (input.endDate < input.startDate) throw invalid('It must end on or after the day it starts.');
    const length = daysBetween(input.startDate, input.endDate);
    if (length > 366) throw invalid('A contest is at most a year long.');
    const weekdays = Array.from({ length: Math.min(length, 6) + 1 }, (_, n) => weekdayOf(addDays(input.startDate, n)));
    if (!weekdays.some((day) => input.days.includes(day))) throw invalid('None of those weekdays fall between the dates.');
  }

  private columns(input: ContestDto): unknown[] {
    return [
      input.title,
      input.kind,
      input.item,
      input.targetQty,
      input.period,
      [...input.days].sort((a, b) => a - b).join(','),
      input.startDate,
      input.endDate,
      input.points,
      input.description,
    ];
  }

  private async saveSalons(client: PoolClient, id: string, salonIds: string[]): Promise<void> {
    if (salonIds.length) await client.query('insert into contest_salons (contest_id, salon_id) select $1, unnest($2::text[])', [id, salonIds]);
  }

  /** Whose work it is, once the contest, the person, the day and the proof are all right. */
  private async checkSubmission(
    client: PoolClient,
    actor: Actor,
    id: string,
    input: { userId?: string; date: string; note: string },
    photos: number,
  ): Promise<ContestPerson> {
    const row = await this.lock(client, actor, id, 'share');
    const settings = await readContestSettings(client);
    const person = (await this.mayFileFor(client, actor, row, settings)).find((each) => each.userId === (input.userId ?? actor.id));
    if (!person) {
      throw fail(
        HttpStatus.FORBIDDEN,
        ErrorCodes.ROLE_NOT_ELIGIBLE,
        input.userId && input.userId !== actor.id
          ? 'You cannot send in work for this person.'
          : row.kind === 'service' && actor.role === 'manager'
            ? 'Only staff take part in a service contest.'
            : 'You do not take part in this contest.',
      );
    }
    const today = todayInKolkata();
    const rules = this.rules(row);
    if (!eligibleDays(rules, today).includes(input.date)) {
      throw fail(
        HttpStatus.BAD_REQUEST,
        ErrorCodes.DAY_NOT_ELIGIBLE,
        statusOf(rules, today) === 'live' ? 'That day does not count in this contest.' : 'This contest is not running now.',
      );
    }
    if (settings.photoRequired && !photos) throw fail(HttpStatus.BAD_REQUEST, ErrorCodes.PROOF_REQUIRED, 'Add a photo of the bill or the work.');
    if (settings.billRequired && !input.note) throw fail(HttpStatus.BAD_REQUEST, ErrorCodes.BILL_REQUIRED, 'Give the bill number or a note.');
    return person;
  }

  private async find(client: Pool | PoolClient, actor: Actor, id: string): Promise<Row> {
    const found = await client.query<Row>(`${SELECT} where c.id = $4`, [actor.salonIds, actor.id, organises(actor), id]);
    const row = found.rows[0];
    if (!row) throw gone();
    if (!row.in_scope) throw fail(HttpStatus.FORBIDDEN, ErrorCodes.OUT_OF_SCOPE, 'This contest does not run at your salons.');
    return row;
  }

  /** `update` where points may be given, so two checks at once add up; `share` to send in work. */
  private async lock(client: PoolClient, actor: Actor, id: string, strength: 'update' | 'share'): Promise<Row> {
    await client.query(`select 1 from contests where id = $1 for ${strength}`, [id]);
    return this.find(client, actor, id);
  }

  private async lockToManage(client: PoolClient, actor: Actor, id: string): Promise<Row> {
    const row = await this.lock(client, actor, id, 'update');
    if (!this.manages(actor, row)) throw forbidden('Only admin or whoever created it can change it.');
    return row;
  }

  private async lockEntry(client: PoolClient, actor: Actor, entryId: string) {
    const missing = () => fail(HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND, 'That entry no longer exists.');
    const found = await client.query<{ contest_id: string }>('select contest_id from contest_entries where id = $1', [entryId]);
    if (!found.rows[0]) throw missing();
    // The contest first, as everywhere else.
    await client.query('select 1 from contests where id = $1 for update', [found.rows[0].contest_id]);
    const entry = await client.query<{
      contest_id: string;
      salon_id: string;
      user_id: string;
      submitted_by: string;
      status: EntryStatus;
      photos: EntryPhoto[];
    }>('select contest_id, salon_id, user_id, submitted_by, status, photos from contest_entries where id = $1 for update', [entryId]);
    const row = entry.rows[0];
    if (!row) throw missing();
    assertSalonAccess(actor, row.salon_id);
    return row;
  }

  private manages(actor: Actor, row: Row): boolean {
    return actor.role === 'admin' || (actor.role === 'cluster' && row.created_by === actor.id);
  }

  /** Everyone who takes part at the reader's salons: derived, never enrolled. */
  private async roster(client: Pool | PoolClient, actor: Actor, id: string): Promise<ContestPerson[]> {
    const result = await client.query<ContestPerson>(
      `select u.id as "userId", u.name, u.role, s.id as "salonId", s.name as "salonName"
       from contests c
       join salons s on s.id = any($2::text[]) and not s.archived and ${runsAt('array[s.id]')}
       join users u on u.active and ((u.role = 'staff' and u.salon_id = s.id) or (c.kind = 'product' and u.role = 'manager' and u.id = s.manager_id))
       where c.id = $1
       order by s.name, u.role, u.name, u.id`,
      [id, actor.salonIds],
    );
    return result.rows;
  }

  /** Whom the caller may send in work for: themselves if they take part, and others as the settings allow. */
  private async mayFileFor(client: Pool | PoolClient, actor: Actor, row: Row, settings: ContestSettings): Promise<ContestPerson[]> {
    if (actor.role === 'admin') return [];
    return (await this.roster(client, actor, row.id)).filter(
      (person) =>
        person.userId === actor.id ||
        (actor.role === 'manager' && settings.managersSubmit && person.role === 'staff') ||
        (actor.role === 'cluster' && settings.clusterSubmit),
    );
  }

  private async read(client: Pool | PoolClient, actor: Actor, id: string): Promise<Contest> {
    const today = todayInKolkata();
    const row = await this.find(client, actor, id);
    const rules = this.rules(row);
    const settings = await readContestSettings(client);
    const people = await this.mayFileFor(client, actor, row, settings);
    const roster = organises(actor) ? await this.roster(client, actor, id) : people;
    // Organisers: their salons'. Others: their own, what they sent in, and that of whom they may send in for.
    const visible = `e.contest_id = $1 and (case when $2::boolean then e.salon_id = any($3::text[])
      else e.user_id = $4::text or e.submitted_by = $4::text or (e.user_id = any($5::text[]) and e.salon_id = any($3::text[])) end)`;
    const params = [id, organises(actor), actor.salonIds, actor.id, people.map((person) => person.userId)];
    const counted = await client.query<EntryRow & { name: string; role: Role; salon_name: string; active: boolean }>(
      `select e.contest_id, e.salon_id, e.user_id, e.date::text as date, e.qty, e.status, u.name, u.role, u.active, s.name as salon_name
       from contest_entries e join users u on u.id = e.user_id join salons s on s.id = e.salon_id where ${visible}`,
      params,
    );
    const entries = await client.query<
      Omit<ContestEntry, 'photos' | 'canDelete' | 'verifiedAt'> & { submittedById: string; verifiedAt: Date | null; photos: EntryPhoto[] }
    >(
      `select e.id, e.user_id as "userId", u.name as "userName", s.name as "salonName", e.submitted_by as "submittedById",
              case when e.submitted_by <> e.user_id then b.name end as "submittedBy",
              e.date::text as date, e.qty, e.note, e.status, v.name as "verifiedBy", e.verified_at as "verifiedAt", e.photos
       from contest_entries e
       join users u on u.id = e.user_id
       join users b on b.id = e.submitted_by
       join salons s on s.id = e.salon_id
       left join users v on v.id = e.verified_by
       where ${visible}
       order by (e.status = 'pending') desc, e.date desc, e.created_at desc, e.id limit ${MAX_ENTRIES}`,
      params,
    );
    // Those who moved salon keep what they sent in; someone deactivated is not shown.
    const shown = [...roster];
    for (const entry of counted.rows) {
      if (!entry.active || shown.some((person) => person.userId === entry.user_id)) continue;
      shown.push({ userId: entry.user_id, name: entry.name, role: entry.role, salonId: entry.salon_id, salonName: entry.salon_name });
    }
    const awards = await client.query<{ user_id: string; source_key: string; points: number }>(
      `select user_id, source_key, points from point_awards where source = 'contest' and source_id = $1 and user_id = any($2::text[])`,
      [id, shown.map((person) => person.userId)],
    );
    const earned = new Map(awards.rows.map((award) => [`${award.user_id} ${award.source_key}`, award.points]));
    const own = counted.rows.filter((entry) => entry.user_id === actor.id);
    const days = eligibleDays(rules, today);
    return {
      ...this.summary(actor, row, await readContestRule(client), own, today),
      participants: shown.map((person) => ({
        ...person,
        pockets: pocketsFor(
          rules,
          counted.rows.filter((entry) => entry.user_id === person.userId),
          today,
        ).map((pocket) => ({ ...pocket, earned: earned.get(`${person.userId} ${pocket.key}`) ?? null })),
      })),
      entries: await Promise.all(
        entries.rows.map(async ({ submittedById, photos, verifiedAt, ...entry }) => ({
          ...entry,
          verifiedAt: verifiedAt?.toISOString() ?? null,
          photos: await Promise.all(
            photos.map(async ({ key, name }) => ({ url: await this.files.signedUrl(key, { expiresIn: '15m', filename: name, disposition: 'inline' }), name })),
          ),
          canDelete:
            actor.role === 'admin'
              ? entry.status !== 'verified'
              : entry.status === 'pending' && (entry.userId === actor.id || submittedById === actor.id),
        })),
      ),
      submit: {
        people: statusOf(rules, today) === 'live' ? people : [],
        days,
        photoRequired: settings.photoRequired,
        billRequired: settings.billRequired,
      },
    };
  }

  private rules(row: Row): Rules {
    return {
      period: row.period,
      targetQty: row.target_qty,
      days: row.days.split(',').map(Number),
      startDate: row.start_date,
      endDate: row.end_date,
      active: row.active,
    };
  }

  private summary(actor: Actor, row: Row, rule: { on: boolean; points: number | null }, own: EntryRow[], today: string): ContestSummary {
    const rules = this.rules(row);
    const now = pocketsFor(rules, [], today)[0]!.key;
    return {
      id: row.id,
      title: row.title,
      kind: row.kind,
      item: row.item,
      targetQty: rules.targetQty,
      period: rules.period,
      days: rules.days,
      startDate: rules.startDate,
      endDate: rules.endDate,
      description: row.description,
      status: statusOf(rules, today),
      points: (row.points ?? (rule.on ? rule.points : null)) || null,
      ownPoints: row.points,
      salonIds: row.salon_ids,
      salonNames: row.salon_names,
      createdBy: row.created_by_name,
      canManage: this.manages(actor, row),
      waiting: row.waiting,
      mine: admits(row.kind, actor.role) ? pocketsFor(rules, own, today).find((pocket) => pocket.key === now)! : null,
    };
  }

  private async deleteFiles(keys: string[]): Promise<void> {
    for (const key of keys) {
      try {
        await this.files.delete(key);
      } catch (failure) {
        this.logger.error(`contest photo cleanup failed for ${key}`, failure);
      }
    }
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
