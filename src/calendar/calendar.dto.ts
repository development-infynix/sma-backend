import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { TASK_ACTIONS, TASK_STATUSES, type TaskAction } from './task-transitions.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[\w-]{1,64}$/;
/** A moment with its offset, e.g. 2026-12-12T18:00:00+05:30 (the screen sends India time). */
export const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const MOMENT_MESSAGE = 'Use a date and time like 2026-12-12T18:00:00+05:30.';

export const EVENT_TYPES = ['task', 'meeting', 'announcement'] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const PRIORITIES = ['low', 'normal', 'high'] as const;
export const ANNOUNCEMENT_KINDS = ['notice', 'event'] as const;
/** A notice's badge: its colour-coded type. Notices only; left out (or null on edit) means no badge. */
export const NOTICE_BADGES = ['warning', 'urgent', 'reminder', 'instruction', 'policy-update', 'congratulations', 'achievements'] as const;
export type NoticeBadge = (typeof NOTICE_BADGES)[number];
/** A dated event announcement's badge: its colour-coded type. Events only; no badge is fine too. */
export const EVENT_BADGES = ['offer', 'celebration', 'contest', 'training', 'launch', 'holiday', 'closure'] as const;
export type EventBadge = (typeof EVENT_BADGES)[number];
/** Every announcement badge; which kind may carry which is the service's check. */
export const BADGES = [...NOTICE_BADGES, ...EVENT_BADGES] as const;
export type Badge = NoticeBadge | EventBadge;

/** POST /calendar. Each type takes its own fields; the service refuses another type's fields (§2.8). */
export class CreateEventDto {
  @IsIn(EVENT_TYPES, { message: 'type must be task, meeting or announcement.' })
  type!: EventType;

  @IsString()
  @MaxLength(200, { message: 'The title can be at most 200 characters.' })
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000, { message: 'The description can be at most 5000 characters.' })
  description?: string;

  // Task
  @ValidateIf((o: CreateEventDto) => o.type === 'task' && o.assigneeIds === undefined)
  @Matches(ID, { message: 'assigneeId must be a user id.' })
  assigneeId?: string;

  /** Several people: one task each, made together as a group. Instead of assigneeId. */
  @ValidateIf((o: CreateEventDto) => o.type === 'task' && o.assigneeIds !== undefined)
  @IsArray()
  @ArrayMinSize(1, { message: 'Choose at least one person.' })
  @ArrayMaxSize(50, { message: 'At most 50 people.' })
  @Matches(ID, { each: true, message: 'assigneeIds must be user ids.' })
  assigneeIds?: string[];

  @ValidateIf((o: CreateEventDto) => o.type === 'task')
  @Matches(MOMENT, { message: MOMENT_MESSAGE })
  deadline?: string;

  @IsOptional()
  @IsIn(PRIORITIES, { message: 'priority must be low, normal or high.' })
  priority?: (typeof PRIORITIES)[number];

  // Meeting
  @ValidateIf((o: CreateEventDto) => o.type === 'meeting')
  @Matches(MOMENT, { message: MOMENT_MESSAGE })
  startsAt?: string;

  @ValidateIf((o: CreateEventDto) => o.type === 'meeting')
  @IsInt({ message: 'durationMinutes must be a whole number.' })
  @Min(15, { message: 'A meeting lasts at least 15 minutes.' })
  @Max(720, { message: 'A meeting lasts at most 12 hours.' })
  durationMinutes?: number;

  @ValidateIf((o: CreateEventDto) => o.type === 'meeting')
  @IsString()
  @MaxLength(500, { message: 'The location can be at most 500 characters.' })
  location?: string;

  @ValidateIf((o: CreateEventDto) => o.type === 'meeting')
  @IsArray()
  @ArrayMinSize(1, { message: 'Invite at least one person.' })
  @ArrayMaxSize(100, { message: 'At most 100 members.' })
  @Matches(ID, { each: true, message: 'memberIds must be user ids.' })
  memberIds?: string[];

  // Announcement: a dated `event` (the default) or a `notice`, which has no dates.
  @IsOptional()
  @IsIn(ANNOUNCEMENT_KINDS, { message: 'kind must be notice or event.' })
  kind?: (typeof ANNOUNCEMENT_KINDS)[number];

  /** A notice or event badge, matching `kind` (the service refuses the other kind's badges). */
  @IsOptional()
  @IsIn(BADGES, { message: 'badge must be an announcement badge.' })
  badge?: Badge;

  @ValidateIf((o: CreateEventDto) => o.type === 'announcement' && o.kind !== 'notice')
  @Matches(DATE, { message: 'startDate must be a date (YYYY-MM-DD).' })
  startDate?: string;

  @ValidateIf((o: CreateEventDto) => o.type === 'announcement' && o.kind !== 'notice')
  @Matches(DATE, { message: 'endDate must be a date (YYYY-MM-DD).' })
  endDate?: string;

  /** Every salon, now and in future (admin only). */
  @IsOptional()
  @IsBoolean({ message: 'audienceAll must be true or false.' })
  audienceAll?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @Matches(ID, { each: true, message: 'audienceSalonIds must be salon ids.' })
  audienceSalonIds?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(512)
  imageKey?: string;
}

/** PATCH /calendar/:id: an event's fields (never its status). Left out: unchanged. Per type, as on create. */
export class UpdateEventDto {
  @IsOptional()
  @IsString()
  @MaxLength(200, { message: 'The title can be at most 200 characters.' })
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000, { message: 'The description can be at most 5000 characters.' })
  description?: string | null;

  @IsOptional()
  @Matches(MOMENT, { message: MOMENT_MESSAGE })
  deadline?: string;

  @IsOptional()
  @IsIn(PRIORITIES, { message: 'priority must be low, normal or high.' })
  priority?: (typeof PRIORITIES)[number];

  @IsOptional()
  @Matches(MOMENT, { message: MOMENT_MESSAGE })
  startsAt?: string;

  @IsOptional()
  @IsInt({ message: 'durationMinutes must be a whole number.' })
  @Min(15, { message: 'A meeting lasts at least 15 minutes.' })
  @Max(720, { message: 'A meeting lasts at most 12 hours.' })
  durationMinutes?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'The location can be at most 500 characters.' })
  location?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'Invite at least one person.' })
  @ArrayMaxSize(100, { message: 'At most 100 members.' })
  @Matches(ID, { each: true, message: 'memberIds must be user ids.' })
  memberIds?: string[];

  @IsOptional()
  @Matches(DATE, { message: 'startDate must be a date (YYYY-MM-DD).' })
  startDate?: string;

  @IsOptional()
  @Matches(DATE, { message: 'endDate must be a date (YYYY-MM-DD).' })
  endDate?: string;

  @IsOptional()
  @IsBoolean({ message: 'audienceAll must be true or false.' })
  audienceAll?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @Matches(ID, { each: true, message: 'audienceSalonIds must be salon ids.' })
  audienceSalonIds?: string[];

  /** A newly uploaded image, replacing the current one. */
  @IsOptional()
  @IsString()
  @MaxLength(512)
  imageKey?: string;

  /** An announcement's badge, matching its kind; null takes it away. */
  @ValidateIf((o: UpdateEventDto) => o.badge !== undefined && o.badge !== null)
  @IsIn(BADGES, { message: 'badge must be an announcement badge.' })
  badge?: Badge | null;

  /** Take the image away. */
  @IsOptional()
  @IsBoolean()
  removeImage?: boolean;
}

/** POST /calendar/:id/actions: one workflow step. `from` is the status the caller saw (409 if it moved on). */
export class EventActionDto {
  @IsIn([...TASK_ACTIONS, 'revoke'], { message: 'Unknown action.' })
  action!: TaskAction | 'revoke';

  /** A task status; `scheduled` for a meeting or an event; `published` for a notice. */
  @IsIn([...TASK_STATUSES, 'scheduled', 'published'], { message: 'from must be the status you saw.' })
  from!: (typeof TASK_STATUSES)[number] | 'scheduled' | 'published';

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'The note can be at most 1000 characters.' })
  note?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'The remarks can be at most 1000 characters.' })
  remarks?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'The reason can be at most 1000 characters.' })
  reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'The hold reason can be at most 1000 characters.' })
  holdReason?: string;

  @IsOptional()
  @Matches(MOMENT, { message: MOMENT_MESSAGE })
  holdUntil?: string;

  @IsOptional()
  @Matches(MOMENT, { message: MOMENT_MESSAGE })
  until?: string;

  @IsOptional()
  @Matches(MOMENT, { message: MOMENT_MESSAGE })
  deadline?: string;

  @IsOptional()
  @Matches(ID, { message: 'assigneeId must be a user id.' })
  assigneeId?: string;
}

/** GET /calendar: events in an India date range, at most 62 days; with neither date, every event, latest change first. */
/** The Updates filter: the status as shown, for every type. */
export const EVENT_STATES = [...TASK_STATUSES, 'upcoming', 'live', 'ended', 'published', 'revoked'] as const;

export class ListEventsDto {
  @IsOptional()
  @Matches(DATE, { message: 'from must be a date (YYYY-MM-DD).' })
  from?: string;

  @IsOptional()
  @Matches(DATE, { message: 'to must be a date (YYYY-MM-DD).' })
  to?: string;

  @IsOptional()
  @IsIn(EVENT_TYPES, { message: 'type must be task, meeting or announcement.' })
  type?: EventType;

  /** Every type but this one (the artifact's Updates leaves announcements to Notices). */
  @IsOptional()
  @IsIn(EVENT_TYPES, { message: 'except must be task, meeting or announcement.' })
  except?: EventType;

  @IsOptional()
  @IsIn(TASK_STATUSES, { message: 'status must be a task status.' })
  status?: (typeof TASK_STATUSES)[number];

  @IsOptional()
  @Matches(ID, { message: 'assigneeId must be a user id.' })
  assigneeId?: string;

  /** Only events created by or assigned to the caller. */
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean({ message: 'mine must be true or false.' })
  mine?: boolean;

  /** With no dates: the page of the list (50 cards a page, a task group counted once). */
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;

  /** With no dates: the status as shown, for every type (a task status, or upcoming, live, ended, cancelled, published, revoked). */
  @IsOptional()
  @IsIn(EVENT_STATES, { message: 'state must be a status of a task, meeting or announcement.' })
  state?: (typeof EVENT_STATES)[number];
}

/** GET /calendar/:id/history. */
export class HistoryDto {
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;
}

/** GET /calendar/people: the assignee picker (task) or the member picker (meeting). */
export class PeopleDto {
  @IsOptional()
  @IsIn(['task', 'meeting'], { message: 'purpose must be task or meeting.' })
  purpose?: 'task' | 'meeting';

  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @IsOptional()
  @Matches(ID, { message: 'selected must be a user id.' })
  selected?: string;
}
