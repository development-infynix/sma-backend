import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDisk, type StorageDisk } from '@nestjs/storage';
import type { Pool, PoolClient } from 'pg';
import type { Actor, Role } from '../auth/actor.js';
import { ErrorCodes, type ErrorCode } from '../common/codes.js';
import { daysBetween, isDate, nowInKolkata, todayInKolkata } from '../common/dates.js';
import { assertSalonAccess } from '../common/scope.js';
import type { EntryPhoto } from '../db/schema/contests.js';
import { PG_POOL } from '../db/tokens.js';
import { readContestRule } from '../points/applications.js';
import { awardContestPoints } from '../points/contests-award.js';
import { SettingsLogService } from '../settings-log/settings-log.service.js';
import { safeFilename, sniffFile } from '../storage/file-type.js';
import { FILES_DISK } from '../storage/storage.options.js';
import type { ContestDto, ContestTaskDto, ContestSettingsDto } from './contests.dto.js';
import {
  admits,
  progressOf,
  statusOf,
  type ContestStatus,
  type EntryStatus,
  type Kind,
  type Dates,
  type Progress,
} from './progress.js';
import { CONTEST_SETTINGS, readContestSettings, saveContestSettings, type ContestSettings } from './settings.js';

type Link = { url: string; name: string };
export type ContestTask = {
  id: string;
  title: string;
  targetQty: number;
  /** The product, as a short-lived link; null: none. */
  image: Link | null;
  /** The reader's own work on it; null: none yet, or they have not joined. */
  mine: EntryStatus | null;
};

export type Contestant = 'staff' | 'manager';

export type ContestSummary = {
  id: string;
  title: string;
  kind: Kind;
  /** What each participant has to complete, in order. */
  tasks: ContestTask[];
  startDate: string;
  endDate: string;
  /** HH:MM, India time. */
  startTime: string;
  endTime: string;
  /** Until when people can join. */
  joinBy: string;
  joinTime: string;
  description: string;
  status: ContestStatus;
  /** What completing every task gives now; null: nothing. */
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
  /** How many have joined, at every salon. */
  joined: number;
  /** The reader; null: never joined, or left. */
  me: 'joined' | 'removed' | null;
  /** Who may join now; those who joined before a setting changed stay in. */
  contestants: Contestant[];
  canJoin: boolean;
  /** Only until they send in work. */
  canLeave: boolean;
  /** The reader's own count now; null: they have not joined. */
  mine: Progress | null;
};

export type ContestPerson = { userId: string; name: string; role: Role; salonId: string; salonName: string };
/** `earned`: the points the contest has given them. */
export type ContestParticipant = ContestPerson & { progress: Progress; earned: number | null };

export type ContestEntry = {
  id: string;
  userId: string;
  userName: string;
  salonName: string;
  taskId: string;
  taskTitle: string;
  date: string;
  note: string;
  status: EntryStatus;
  verifiedBy: string | null;
  verifiedAt: string | null;
  /** Its proof, as short-lived links; `image`: it can be shown as a picture. */
  files: Array<Link & { image: boolean }>;
  canDelete: boolean;
};

export type Contest = ContestSummary & {
  /** Everyone who joined, for every reader. */
  participants: ContestParticipant[];
  /** Those the host removed; empty for anyone who does not manage it. */
  removed: ContestPerson[];
  /** Admin, cluster managers and whoever hosts it: from their salons. Others: their own. Waiting ones first, then newest; at most 300. */
  entries: ContestEntry[];
  /** Whether the reader may send in work now. */
  submit: { open: boolean; proofRequired: boolean };
};

export type MyContests = { month: string; points: number; hits: number; waiting: number };

type TaskRow = { id: string; title: string; targetQty: number; image: EntryPhoto | null };
type Row = {
  id: string;
  title: string;
  kind: Kind;
  tasks: TaskRow[];
  start_date: string;
  end_date: string;
  start_time: string;
  end_time: string;
  join_by: string;
  join_time: string;
  points: number | null;
  description: string;
  active: boolean;
  on_hold: boolean;
  created_by: string;
  created_by_name: string;
  salon_ids: string[];
  salon_names: string[];
  waiting: number;
  in_scope: boolean;
  joined: number;
  me: 'joined' | 'removed' | null;
};
type EntryRow = { contest_id: string; task_id: string; user_id: string; status: EntryStatus };

const PAGE = 60;
const MAX_ENTRIES = 300;
export const MAX_FILES = 3;
export const FILE_MAX_BYTES = 10 * 1024 * 1024;
const IMAGES = { types: new Set(['jpg', 'jpeg', 'png', 'webp']), message: 'Use a JPEG, PNG or WebP image.' };
const PROOF = {
  types: new Set([...IMAGES.types, 'pdf', 'xls', 'xlsx', 'csv', 'doc', 'docx']),
  message: 'Use an image (JPEG, PNG or WebP), PDF, Excel, CSV or Word file.',
};

const fail = (status: HttpStatus, code: ErrorCode, message: string) => new HttpException({ code, message }, status);
const invalid = (message: string) => fail(HttpStatus.BAD_REQUEST, ErrorCodes.VALIDATION, message);
const conflict = (message: string) => fail(HttpStatus.CONFLICT, ErrorCodes.CONFLICT, message);
const locked = (message: string) => fail(HttpStatus.CONFLICT, ErrorCodes.RECORD_LOCKED, message);
const forbidden = (message: string) => fail(HttpStatus.FORBIDDEN, ErrorCodes.FORBIDDEN, message);
const HELD = 'The host has put this contest on hold.';
const gone = () => fail(HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND, 'That contest no longer exists.');

/** Now in India, comparable with a contest's start and end. */
const rightNow = () => `${todayInKolkata()} ${nowInKolkata()}`;
const ENDS = `(c.end_date::text || ' ' || c.end_time)`;

const organises = (actor: Actor) => actor.role === 'admin' || actor.role === 'cluster';

const runsAt = (salons: string) => `(not exists (select 1 from contest_salons x where x.contest_id = c.id)
  or exists (select 1 from contest_salons x where x.contest_id = c.id and x.salon_id = any(${salons}::text[])))`;
/** It runs at one of the reader's salons; someone with no salon has none. */
const IN_SCOPE = `(cardinality($1::text[]) > 0 and ${runsAt('$1')})`;
/** Work of someone the host removed is kept, but seen and counted nowhere. */
const COUNTS = `exists (select 1 from contest_participants p where p.contest_id = e.contest_id and p.user_id = e.user_id and p.removed_at is null)`;
/** $1: the reader's salons, $2: the reader, $3: they organise contests. */
const SELECT = `select c.id, c.title, c.kind, c.start_date::text as start_date, c.end_date::text as end_date, c.start_time, c.end_time, c.join_by::text as join_by, c.join_time,
    c.points, c.description, c.active, c.on_hold, c.created_by, cb.name as created_by_name, ${IN_SCOPE} as in_scope,
    (select coalesce(json_agg(json_build_object('id', t.id, 'title', t.title, 'targetQty', t.target_qty, 'image', t.image) order by t.position), '[]')
     from contest_tasks t where t.contest_id = c.id) as tasks,
    array(select x.salon_id from contest_salons x where x.contest_id = c.id order by x.salon_id) as salon_ids,
    array(select s.name from contest_salons x join salons s on s.id = x.salon_id
          where x.contest_id = c.id and s.id = any($1::text[]) order by s.name) as salon_names,
    (select count(*)::int from contest_entries e where e.contest_id = c.id and e.status = 'pending' and ${COUNTS}
       and (case when $3::boolean then e.salon_id = any($1::text[]) else e.user_id = $2::text end)) as waiting,
    (select count(*)::int from contest_participants p join users u on u.id = p.user_id and u.active
     where p.contest_id = c.id and p.removed_at is null) as joined,
    (select case when p.removed_at is null then 'joined' else 'removed' end from contest_participants p
     where p.contest_id = c.id and p.user_id = $2::text) as me
  from contests c join users cb on cb.id = c.created_by`;

/**
 * Contests (docs/contests.md): admin hosts them, and where admin allows it cluster and salon managers for their salons; staff, and salon managers
 * in product contests, join and complete its tasks with proof; the cluster manager or admin checks each once.
 * Progress and a contest's status are worked out when read.
 */
@Injectable()
export class ContestsService {
  private readonly logger = new Logger(ContestsService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @InjectDisk(FILES_DISK) private readonly files: StorageDisk,
    private readonly log: SettingsLogService,
  ) {}

  /** Live: running now or still to come, soonest first. All, and ended (over, or ended early): newest first, 60 a page. */
  async list(actor: Actor, view: 'live' | 'all' | 'ended', page: number): Promise<{ items: ContestSummary[]; hasMore: boolean; canCreate: boolean }> {
    const now = rightNow();
    const reader = [actor.salonIds, actor.id, organises(actor)];
    const [rule, settings, found] = await Promise.all([
      readContestRule(this.pool),
      readContestSettings(this.pool),
      view === 'live'
        ? this.pool.query<Row>(`${SELECT} where ${IN_SCOPE} and c.active and ${ENDS} >= $4 order by c.start_date, c.start_time, c.title, c.id`, [...reader, now])
        : this.pool.query<Row>(
            `${SELECT} where ${IN_SCOPE} and ($6::text is null or not c.active or ${ENDS} < $6)
             order by c.start_date desc, c.start_time desc, c.title, c.id limit $4 offset $5`,
            [...reader, PAGE + 1, (page - 1) * PAGE, view === 'ended' ? now : null],
          ),
    ]);
    const hasMore = view !== 'live' && found.rows.length > PAGE;
    const rows = hasMore ? found.rows.slice(0, PAGE) : found.rows;
    const own = organises(actor)
      ? []
      : (
          await this.pool.query<EntryRow>(
            `select contest_id, task_id, user_id, status from contest_entries
             where user_id = $1 and contest_id = any($2::text[])`,
            [actor.id, rows.map((row) => row.id)],
          )
        ).rows;
    return {
      items: await Promise.all(rows.map((row) => this.summary(actor, row, rule, settings, own.filter((entry) => entry.contest_id === row.id)))),
      hasMore,
      canCreate: this.mayHost(actor, settings),
    };
  }

  get(actor: Actor, id: string): Promise<Contest> {
    return this.read(this.pool, actor, id);
  }

  /** The reader's own month: points contests gave, tasks completed (verified), and what still waits to be checked. */
  async mine(actor: Actor, monthParam?: string): Promise<MyContests> {
    const month = monthParam ?? todayInKolkata().slice(0, 7);
    const result = await this.pool.query<Omit<MyContests, 'month'>>(
      `select coalesce(sum(a.points), 0)::int as points,
              (select count(*)::int from contest_entries e where e.user_id = $1 and e.status = 'verified' and ${COUNTS}
                 and e.date >= $2::date and e.date < ($2::date + interval '1 month')::date) as hits,
              (select count(*)::int from contest_entries e where e.user_id = $1 and e.status = 'pending' and ${COUNTS}) as waiting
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

  saveSettings(actor: Actor, sent: ContestSettingsDto): Promise<ContestSettings> {
    return this.inTransaction(async (client) => {
      const before = await readContestSettings(client);
      const input: ContestSettings = {
        clusterHost: sent.clusterHost,
        managersHost: sent.managersHost,
        staffJoin: sent.staffJoin ?? before.staffJoin,
        managersJoin: sent.managersJoin ?? before.managersJoin,
        proofRequired: sent.proofRequired,
      };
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
    if (`${input.endDate} ${input.endTime}` < rightNow()) throw invalid('A new contest cannot already be over.');
    if (`${input.joinBy} ${input.joinTime}` < rightNow()) throw invalid('Participation cannot close in the past.');
    return this.inTransaction(async (client) => {
      if (!this.mayHost(actor, await readContestSettings(client))) throw forbidden('Admin has not allowed you to create contests.');
      const id = randomUUID();
      await client.query(
        `insert into contests (id, title, kind, start_date, end_date, start_time, end_time, join_by, join_time, points, description, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [id, ...this.columns(input), actor.id],
      );
      await this.saveTasks(client, id, [], input.tasks);
      await this.saveSalons(client, id, input.salonIds);
      return this.read(client, actor, id);
    });
  }

  /** Those who joined and what was sent in must still fit: the same kind, its dates inside, its salons kept. */
  async edit(actor: Actor, id: string, input: ContestDto): Promise<Contest> {
    this.check(actor, input);
    let unused: EntryPhoto[] = [];
    const saved = await this.inTransaction(async (client) => {
      const row = await this.lockToManage(client, actor, id);
      if (!row.active) throw locked('It has ended, so it cannot be changed.');
      const end = `${input.endDate} ${input.endTime}`;
      if (end !== this.dates(row).end && end < rightNow()) throw invalid('To stop it now, end the contest.');
      const used = await client.query<{ first: string | null; last: string | null; salons: string[] }>(
        `select min(date)::text as first, max(date)::text as last, coalesce(array_agg(distinct salon_id), '{}') as salons
         from contest_entries where contest_id = $1`,
        [id],
      );
      const { first, last, salons } = used.rows[0]!;
      if (row.joined && input.kind !== row.kind) throw conflict('People have joined, so product or service cannot change.');
      if (input.salonIds.length) {
        const left = await client.query(
          `select 1 from contest_participants p join users u on u.id = p.user_id and u.active
           where p.contest_id = $1 and p.removed_at is null and p.salon_id <> all($2::text[]) limit 1`,
          [id, input.salonIds],
        );
        if (left.rowCount) throw conflict('Someone from a salon you took out has joined. Keep that salon, or remove them first.');
      }
      if (first && last) {
        if (input.kind !== row.kind) {
          throw conflict('Work has been sent in, so product or service cannot change.');
        }
        if (input.startDate > first || input.endDate < last) throw conflict(`Work has been sent in from ${first} to ${last}: the dates must include it.`);
        if (input.salonIds.length && salons.some((salon) => !input.salonIds.includes(salon))) {
          throw conflict('Work has been sent in from a salon you took out. Keep that salon.');
        }
      }
      await client.query(
        `update contests set title = $2, kind = $3, start_date = $4, end_date = $5, start_time = $6, end_time = $7, join_by = $8, join_time = $9,
                points = $10, description = $11, on_hold = $12 where id = $1`,
        [id, ...this.columns(input), input.onHold ?? false],
      );
      unused = await this.saveTasks(client, id, row.tasks, input.tasks);
      // Only a product has an image.
      if (input.kind !== 'product') {
        await client.query('update contest_tasks set image = null where contest_id = $1', [id]);
        unused = row.tasks.flatMap((task) => task.image ?? []);
      }
      await client.query('delete from contest_salons where contest_id = $1', [id]);
      await this.saveSalons(client, id, input.salonIds);
      // With a task taken out, someone may have completed the rest.
      await awardContestPoints(client, id);
      return this.read(client, actor, id);
    });
    await this.deleteFiles(unused.map((image) => image.key));
    return saved;
  }

  /** A task's product image, in place of any before it; null takes it off. */
  async setImage(actor: Actor, id: string, taskId: string, file: { buffer: Buffer; filename: string } | null): Promise<Contest> {
    const check = async (client: PoolClient) => {
      const row = await this.lockToManage(client, actor, id);
      if (!row.active) throw locked('It has ended, so it cannot be changed.');
      if (file && row.kind !== 'product') throw invalid('Only a product has an image.');
      return this.task(row, taskId);
    };
    // Checked before anything is stored, and again when it is saved.
    await this.inTransaction(check);
    const image = file && this.file(`${id}/image`, file, IMAGES);
    try {
      if (file && image) await this.store(image, file.buffer);
      const { saved, before } = await this.inTransaction(async (client) => {
        const task = await check(client);
        await client.query('update contest_tasks set image = $2 where id = $1', [taskId, image && JSON.stringify(image)]);
        return { saved: await this.read(client, actor, id), before: task.image };
      });
      if (before) await this.deleteFiles([before.key]);
      return saved;
    } catch (error) {
      if (image) await this.deleteFiles([image.key]);
      throw error;
    }
  }

  /** Stops it early; every entry stays and can still be checked. */
  end(actor: Actor, id: string): Promise<Contest> {
    return this.inTransaction(async (client) => {
      const row = await this.lockToManage(client, actor, id);
      const status = statusOf(this.dates(row), rightNow());
      if (status === 'ended' || status === 'finished') throw locked('It is already over.');
      await client.query('update contests set active = false where id = $1', [id]);
      return this.read(client, actor, id);
    });
  }

  /** With everything sent in; points already given stay. */
  async remove(actor: Actor, id: string): Promise<{ id: string }> {
    const keys = await this.inTransaction(async (client) => {
      const { tasks } = await this.lockToManage(client, actor, id);
      const sent = await client.query<{ photos: EntryPhoto[] }>('select photos from contest_entries where contest_id = $1', [id]);
      await client.query('delete from contests where id = $1', [id]);
      return [...sent.rows.flatMap((row) => row.photos), ...tasks.flatMap((task) => task.image ?? [])].map((file) => file.key);
    });
    await this.deleteFiles(keys);
    return { id };
  }

  /** Open from when it is created until participation closes, also before it starts. */
  join(actor: Actor, id: string): Promise<Contest> {
    return this.inTransaction(async (client) => {
      const row = await this.lock(client, actor, id, 'share');
      if (row.me === 'joined') return this.read(client, actor, id);
      if (row.me === 'removed') throw forbidden('The host removed you from this contest. Only they can add you back.');
      const person = await this.eligible(client, id, actor.id);
      if (!person) throw this.notEligible(row, actor);
      if (!this.contestants(row, await readContestSettings(client)).some((role) => role === actor.role)) {
        throw forbidden(`Admin has not allowed ${actor.role === 'staff' ? 'staff' : 'salon managers'} to participate in contests.`);
      }
      this.assertRunning(row);
      if (`${row.join_by} ${row.join_time}` < rightNow()) throw locked('Participation has closed.');
      await client.query(
        'insert into contest_participants (contest_id, user_id, salon_id) values ($1, $2, $3) on conflict do nothing',
        [id, actor.id, person.salonId],
      );
      return this.read(client, actor, id);
    });
  }

  leave(actor: Actor, id: string): Promise<Contest> {
    return this.inTransaction(async (client) => {
      // `update`, so no work comes in meanwhile.
      const row = await this.lock(client, actor, id, 'update');
      if (row.me !== 'joined') throw conflict('You have not joined this contest.');
      this.assertRunning(row);
      const sent = await client.query('select 1 from contest_entries where contest_id = $1 and user_id = $2 limit 1', [id, actor.id]);
      if (sent.rowCount) throw locked('You have submitted work, so only the host can remove you.');
      await client.query('delete from contest_participants where contest_id = $1 and user_id = $2', [id, actor.id]);
      return this.read(client, actor, id);
    });
  }

  /** Their work stops counting; points already given stay. */
  removeParticipant(actor: Actor, id: string, userId: string): Promise<Contest> {
    return this.inTransaction(async (client) => {
      await this.lockToManage(client, actor, id);
      const removed = await client.query(
        `update contest_participants set removed_at = now(), removed_by = $3
         where contest_id = $1 and user_id = $2 and removed_at is null`,
        [id, userId, actor.id],
      );
      if (!removed.rowCount) throw fail(HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND, 'They are not in this contest any more.');
      return this.read(client, actor, id);
    });
  }

  /** With the work they had sent in; also after participation closed. */
  addBack(actor: Actor, id: string, userId: string): Promise<Contest> {
    return this.inTransaction(async (client) => {
      await this.lockToManage(client, actor, id);
      const person = await this.eligible(client, id, userId);
      if (!person) throw conflict('They can no longer take part in this contest.');
      const back = await client.query(
        `update contest_participants set removed_at = null, removed_by = null, salon_id = $3
         where contest_id = $1 and user_id = $2 and removed_at is not null`,
        [id, userId, person.salonId],
      );
      if (!back.rowCount) throw fail(HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND, 'They were not removed from this contest.');
      // A task may have been taken out meanwhile.
      await awardContestPoints(client, id);
      return this.read(client, actor, id);
    });
  }

  /** The caller completed a task; it counts for points once verified. */
  async submit(actor: Actor, id: string, taskId: string, note: string, files: Array<{ buffer: Buffer; filename: string }>): Promise<Contest> {
    if (note.length > 200) throw invalid('The note is at most 200 characters.');
    // Checked before anything is stored, and again when it is saved.
    await this.inTransaction((client) => this.checkSubmission(client, actor, id, taskId, files.length));
    const entryId = randomUUID();
    const proofs = files.map((file) => ({ kept: this.file(`${id}/${entryId}`, file, PROOF), buffer: file.buffer }));
    try {
      for (const { kept, buffer } of proofs) await this.store(kept, buffer);
      return await this.inTransaction(async (client) => {
        const person = await this.checkSubmission(client, actor, id, taskId, files.length);
        const saved = await client.query(
          `insert into contest_entries (id, contest_id, task_id, salon_id, user_id, date, note, photos)
           values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (task_id, user_id) where status <> 'rejected' do nothing`,
          [entryId, id, taskId, person.salonId, actor.id, todayInKolkata(), note, JSON.stringify(proofs.map((proof) => proof.kept))],
        );
        if (!saved.rowCount) throw conflict('You have already submitted this task.');
        return this.read(client, actor, id);
      });
    } catch (error) {
      await this.deleteFiles(proofs.map((proof) => proof.kept.key));
      throw error;
    }
  }

  /** While it waits: whoever sent it in, or admin. Admin also a rejected one; a verified one stays. */
  async removeEntry(actor: Actor, entryId: string): Promise<Contest> {
    const { contest, keys } = await this.inTransaction(async (client) => {
      const entry = await this.lockEntry(client, actor, entryId);
      if (actor.role !== 'admin' && entry.user_id !== actor.id) {
        throw forbidden('Only whoever sent it in, or admin, can remove it.');
      }
      if (actor.role !== 'admin' && entry.on_hold) throw locked(HELD);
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
      if (!entry.counts) throw locked('They were removed from the contest, so their work is not checked.');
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
        `update contest_entries e set status = 'verified', verified_by = $2, verified_at = now()
         where contest_id = $1 and status = 'pending' and salon_id = any($3::text[]) and ${COUNTS}`,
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
    if (`${input.endDate} ${input.endTime}` <= `${input.startDate} ${input.startTime}`) throw invalid('It must end after it starts.');
    if (!isDate(input.joinBy)) throw invalid('Use a real date (YYYY-MM-DD).');
    if (`${input.joinBy} ${input.joinTime}` > `${input.endDate} ${input.endTime}`) throw invalid('Participation must close by the time it ends.');
    if (daysBetween(input.startDate, input.endDate) > 366) throw invalid('A contest is at most a year long.');
  }

  private columns(input: ContestDto): unknown[] {
    return [
      input.title,
      input.kind,
      input.startDate,
      input.endDate,
      input.startTime,
      input.endTime,
      input.joinBy,
      input.joinTime,
      input.points,
      input.description,
    ];
  }

  /** Gives the images no longer used. A task someone sent in work for stays. */
  private async saveTasks(client: PoolClient, id: string, before: TaskRow[], tasks: ContestTaskDto[]): Promise<EntryPhoto[]> {
    const kept = tasks.flatMap((task) => task.id ?? []);
    if (new Set(kept).size < kept.length || kept.some((each) => !before.some((task) => task.id === each))) {
      throw conflict('Its tasks have changed meanwhile. Open the contest again.');
    }
    const out = before.filter((task) => !kept.includes(task.id));
    const used = await client.query<{ title: string }>(
      'select t.title from contest_tasks t where t.id = any($1::text[]) and exists (select 1 from contest_entries e where e.task_id = t.id) limit 1',
      [out.map((task) => task.id)],
    );
    if (used.rows[0]) throw conflict(`Work has been sent in for "${used.rows[0].title}", so that task stays.`);
    await client.query('delete from contest_tasks where id = any($1::text[])', [out.map((task) => task.id)]);
    await client.query(
      `insert into contest_tasks (id, contest_id, position, title, target_qty)
       select each.id, $1, each.position, each.title, each.qty
       from unnest($2::text[], $3::int[], $4::text[], $5::int[]) as each (id, position, title, qty)
       on conflict (id) do update set position = excluded.position, title = excluded.title, target_qty = excluded.target_qty`,
      [
        id,
        tasks.map((task) => task.id ?? randomUUID()),
        tasks.map((_, index) => index),
        tasks.map((task) => task.title),
        tasks.map((task) => task.targetQty),
      ],
    );
    return out.flatMap((task) => task.image ?? []);
  }

  private task(row: Row, taskId: string): TaskRow {
    const task = row.tasks.find((each) => each.id === taskId);
    if (!task) throw fail(HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND, 'That task is no longer in the contest.');
    return task;
  }

  private async saveSalons(client: PoolClient, id: string, salonIds: string[]): Promise<void> {
    if (salonIds.length) await client.query('insert into contest_salons (contest_id, salon_id) select $1, unnest($2::text[])', [id, salonIds]);
  }

  /** The caller as a participant, once the contest, the person, the task and the proof are all right. */
  private async checkSubmission(client: PoolClient, actor: Actor, id: string, taskId: string, files: number): Promise<ContestPerson> {
    const row = await this.lock(client, actor, id, 'share');
    const person = await this.eligible(client, id, actor.id);
    if (!person) throw this.notEligible(row, actor);
    if (row.me === 'removed') throw forbidden('The host removed you from this contest.');
    if (!row.me) throw conflict('Participate in the contest first.');
    this.assertRunning(row);
    if (statusOf(this.dates(row), rightNow()) !== 'live') throw locked('This contest is not running now.');
    this.task(row, taskId);
    const sent = await client.query("select 1 from contest_entries where task_id = $1 and user_id = $2 and status <> 'rejected'", [taskId, actor.id]);
    if (sent.rowCount) throw conflict('You have already submitted this task.');
    if ((await readContestSettings(client)).proofRequired && !files) {
      throw fail(HttpStatus.BAD_REQUEST, ErrorCodes.PROOF_REQUIRED, 'Add proof that the task is done.');
    }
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
      status: EntryStatus;
      photos: EntryPhoto[];
      counts: boolean;
      on_hold: boolean;
    }>(`select contest_id, salon_id, user_id, status, photos, ${COUNTS} as counts,
          (select c.on_hold from contests c where c.id = e.contest_id) as on_hold from contest_entries e where id = $1 for update`, [entryId]);
    const row = entry.rows[0];
    if (!row) throw missing();
    assertSalonAccess(actor, row.salon_id);
    return row;
  }

  private manages(actor: Actor, row: Row): boolean {
    return actor.role === 'admin' || ((actor.role === 'cluster' || actor.role === 'manager') && row.created_by === actor.id);
  }

  /** May create one. What they already created stays theirs to manage if this is switched off. */
  private mayHost(actor: Actor, settings: ContestSettings): boolean {
    return actor.role === 'admin' || (actor.role === 'cluster' && settings.clusterHost) || (actor.role === 'manager' && settings.managersHost);
  }

  /** Who may join it now, by its kind and the settings. */
  private contestants(row: Row, settings: ContestSettings): Contestant[] {
    const allowed = { staff: settings.staffJoin, manager: settings.managersJoin };
    return (['staff', 'manager'] as const).filter((role) => allowed[role] && admits(row.kind, role));
  }

  private notEligible(row: Row, actor: Actor): HttpException {
    return fail(
      HttpStatus.FORBIDDEN,
      ErrorCodes.ROLE_NOT_ELIGIBLE,
      row.kind === 'service' && actor.role === 'manager' ? 'Only staff take part in a service contest.' : 'You cannot take part in this contest.',
    );
  }

  private assertRunning(row: Row): void {
    if (!this.running(row)) throw locked(statusOf(this.dates(row), rightNow()) === 'on_hold' ? HELD : 'This contest is over.');
  }

  /** Live or still to come, and not on hold. */
  private running(row: Row): boolean {
    const status = statusOf(this.dates(row), rightNow());
    return status === 'live' || status === 'upcoming';
  }

  /** The person, if their role and salon let them take part, whether or not they joined. */
  private async eligible(client: Pool | PoolClient, id: string, userId: string): Promise<ContestPerson | undefined> {
    const result = await client.query<ContestPerson>(
      `select u.id as "userId", u.name, u.role, s.id as "salonId", s.name as "salonName"
       from contests c
       join salons s on not s.archived and ${runsAt('array[s.id]')}
       join users u on u.id = $2 and u.active and ((u.role = 'staff' and u.salon_id = s.id) or (c.kind = 'product' and u.role = 'manager' and u.id = s.manager_id))
       where c.id = $1
       order by s.name, s.id limit 1`,
      [id, userId],
    );
    return result.rows[0];
  }

  private async read(client: Pool | PoolClient, actor: Actor, id: string): Promise<Contest> {
    const row = await this.find(client, actor, id);
    const settings = await readContestSettings(client);
    const people = await client.query<ContestPerson & { removed: boolean }>(
      `select u.id as "userId", u.name, u.role, s.id as "salonId", s.name as "salonName", p.removed_at is not null as removed
       from contest_participants p join users u on u.id = p.user_id and u.active join salons s on s.id = p.salon_id
       where p.contest_id = $1 order by s.name, u.role, u.name, u.id`,
      [id],
    );
    const pick = (removed: boolean) => people.rows.filter((each) => each.removed === removed).map(({ userId, name, role, salonId, salonName }) => ({ userId, name, role, salonId, salonName }));
    const joined = pick(false);
    const seesAll = organises(actor) || this.manages(actor, row);
    const visible = `e.contest_id = $1 and (e.user_id = $4::text or ($2::boolean and e.salon_id = any($3::text[]))) and ${COUNTS}`;
    const params = [id, seesAll, actor.salonIds, actor.id];
    const counted = await client.query<EntryRow>(
      `select contest_id, task_id, user_id, status from contest_entries e where contest_id = $1 and ${COUNTS}`,
      [id],
    );
    const entries = await client.query<
      Omit<ContestEntry, 'files' | 'canDelete' | 'verifiedAt'> & { verifiedAt: Date | null; photos: EntryPhoto[] }
    >(
      `select e.id, e.user_id as "userId", u.name as "userName", s.name as "salonName",
              t.id as "taskId", t.title as "taskTitle", e.date::text as date, e.note, e.status, v.name as "verifiedBy", e.verified_at as "verifiedAt", e.photos
       from contest_entries e
       join contest_tasks t on t.id = e.task_id
       join users u on u.id = e.user_id
       join salons s on s.id = e.salon_id
       left join users v on v.id = e.verified_by
       where ${visible}
       order by (e.status = 'pending') desc, e.date desc, e.created_at desc, e.id limit ${MAX_ENTRIES}`,
      params,
    );
    const awards = await client.query<{ user_id: string; points: number }>(
      `select user_id, points from point_awards where source = 'contest' and source_id = $1 and user_id = any($2::text[])`,
      [id, joined.map((person) => person.userId)],
    );
    const earned = new Map(awards.rows.map((award) => [award.user_id, award.points]));
    const own = counted.rows.filter((entry) => entry.user_id === actor.id);
    return {
      ...(await this.summary(actor, row, await readContestRule(client), settings, own)),
      participants: joined.map((person) => ({
        ...person,
        progress: progressOf(row.tasks.length, counted.rows.filter((entry) => entry.user_id === person.userId)),
        earned: earned.get(person.userId) ?? null,
      })),
      removed: this.manages(actor, row) ? pick(true) : [],
      entries: await Promise.all(
        entries.rows.map(async ({ photos, verifiedAt, ...entry }) => ({
          ...entry,
          verifiedAt: verifiedAt?.toISOString() ?? null,
          files: await Promise.all(photos.map(async (file) => ({ ...(await this.link(file)), image: file.contentType.startsWith('image/') }))),
          canDelete:
            actor.role === 'admin'
              ? entry.status !== 'verified'
              : entry.status === 'pending' && entry.userId === actor.id && !row.on_hold,
        })),
      ),
      submit: {
        open: row.me === 'joined' && statusOf(this.dates(row), rightNow()) === 'live' && Boolean(await this.eligible(client, id, actor.id)),
        proofRequired: settings.proofRequired,
      },
    };
  }

  private dates(row: Row): Dates {
    return { start: `${row.start_date} ${row.start_time}`, end: `${row.end_date} ${row.end_time}`, active: row.active, onHold: row.on_hold };
  }

  private async summary(actor: Actor, row: Row, rule: { on: boolean; points: number | null }, settings: ContestSettings, own: EntryRow[]): Promise<ContestSummary> {
    const contestants = this.contestants(row, settings);
    return {
      id: row.id,
      title: row.title,
      kind: row.kind,
      tasks: await Promise.all(
        row.tasks.map(async ({ id, title, targetQty, image }) => {
          const mine = row.me === 'joined' ? own.filter((entry) => entry.task_id === id).map((entry) => entry.status) : [];
          // Rejected only until it is sent in again.
          const status = mine.find((each) => each !== 'rejected') ?? mine[0] ?? null;
          return { id, title, targetQty, image: image && (await this.link(image)), mine: status };
        }),
      ),
      startDate: row.start_date,
      endDate: row.end_date,
      startTime: row.start_time,
      endTime: row.end_time,
      joinBy: row.join_by,
      joinTime: row.join_time,
      description: row.description,
      status: statusOf(this.dates(row), rightNow()),
      points: (row.points ?? (rule.on ? rule.points : null)) || null,
      ownPoints: row.points,
      salonIds: row.salon_ids,
      salonNames: row.salon_names,
      createdBy: row.created_by_name,
      canManage: this.manages(actor, row),
      waiting: row.waiting,
      joined: row.joined,
      me: row.me,
      contestants,
      canJoin: contestants.some((role) => role === actor.role) && !row.me && this.running(row) && rightNow() <= `${row.join_by} ${row.join_time}`,
      canLeave: row.me === 'joined' && this.running(row) && own.length === 0,
      mine: row.me === 'joined' ? progressOf(row.tasks.length, own) : null,
    };
  }

  private async link({ key, name }: EntryPhoto): Promise<Link> {
    return { url: await this.files.signedUrl(key, { expiresIn: '15m', filename: name, disposition: 'inline' }), name };
  }

  /** Where a file will be kept, once it is known to be one of those allowed. */
  private file(folder: string, { buffer, filename }: { buffer: Buffer; filename: string }, allowed: typeof PROOF): EntryPhoto {
    const detected = sniffFile(buffer, filename);
    if (!detected || !allowed.types.has(detected.extension)) {
      throw fail(HttpStatus.UNSUPPORTED_MEDIA_TYPE, ErrorCodes.INVALID_IMAGE, allowed.message);
    }
    return { key: `contests/${folder}/${randomUUID()}.${detected.extension}`, name: safeFilename(filename), contentType: detected.contentType };
  }

  private async store(photo: EntryPhoto, buffer: Buffer): Promise<void> {
    await this.files.put(photo.key, buffer, {
      contentType: photo.contentType,
      contentLength: buffer.length,
      contentDisposition: `inline; filename="${photo.name}"`,
      metadata: { originalname: photo.name },
    });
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
