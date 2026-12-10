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
  MinLength,
  ValidateNested,
} from 'class-validator';
import { LEAVE_TYPES } from '../db/schema/leaves.js';

const ID = /^[\w-]{1,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const blankToUndefined = ({ value }: { value: unknown }) =>
  typeof value === 'string' && value.trim() === '' ? undefined : typeof value === 'string' ? value.trim() : value;

export type LeaveType = (typeof LEAVE_TYPES)[number];
export const HALVES = ['full', 'first', 'second'] as const;
export type Half = (typeof HALVES)[number];
export const LEAVE_STATUSES = ['pending', 'hr_approved', 'approved', 'rejected', 'cancelled'] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];

/** POST /leaves (leave-module.md L3, L8, L11). */
export class ApplyLeaveDto {
  @IsIn(LEAVE_TYPES, { message: 'Choose a leave type.' })
  type!: LeaveType;

  @Matches(DATE, { message: 'Choose the From date.' })
  from!: string;

  @Matches(DATE, { message: 'Choose the To date.' })
  to!: string;

  @IsOptional()
  @IsIn(HALVES, { message: 'Choose full day, first half or second half.' })
  half?: Half;

  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Write the reason for leave.' })
  @MaxLength(1000, { message: 'The reason can be at most 1000 characters.' })
  reason!: string;
  // No attachment here: a certificate or proof is submitted later, with POST /leaves/:id/attachment.
}

/** Approve, reject or cancel: the note to the applicant (L13). */
export class LeaveNoteDto {
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'The note can be at most 1000 characters.' })
  note?: string;
}

/** GET /leaves. */
export class ListLeavesDto {
  @IsOptional()
  @IsIn([...LEAVE_STATUSES, 'all'], { message: 'Choose pending, hr_approved, approved, rejected, cancelled or all.' })
  status?: LeaveStatus | 'all';

  /** A salon id, or `none` for applications with no salon (cluster managers). */
  @IsOptional()
  @Matches(ID, { message: 'salonId must be a salon id.' })
  salonId?: string;

  /** `true`: the caller's own applications and those they made for someone; `false`: everyone else's (a manager's Team). */
  @IsOptional()
  @IsIn(['true', 'false'])
  mine?: 'true' | 'false';

  /** YYYY-MM: only leave that touches this month. */
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must be YYYY-MM.' })
  month?: string;

  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;
}

/** GET /leaves/calendar. */
export class LeaveCalendarDto {
  @Matches(DATE, { message: 'from must be YYYY-MM-DD.' })
  from!: string;

  @Matches(DATE, { message: 'to must be YYYY-MM-DD.' })
  to!: string;

  @IsOptional()
  @Matches(ID, { message: 'salonId must be a salon id.' })
  salonId?: string;
}

export class LeavePageDto {
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;
}

/** POST /leaves/:id/attachment: the applicant adds (or replaces) the report on a waiting application. */
export class LeaveAttachDto {
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  attachmentKey!: string;

  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  attachmentName?: string;
}

export class LeavePolicyDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Give each policy a title.' })
  @MaxLength(80, { message: 'A policy title can be at most 80 characters.' })
  title!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Write each policy.' })
  @MaxLength(500, { message: 'A policy can be at most 500 characters.' })
  text!: string;
}

/** PATCH /leaves/policies (admin): the whole set, replaced. */
export class LeaveSettingsDto {
  @Type(() => Number)
  @IsInt({ message: 'Notice must be whole days.' })
  @Min(0, { message: 'Notice can be 0 to 60 days.' })
  @Max(60, { message: 'Notice can be 0 to 60 days.' })
  noticeDays!: number;

  @IsBoolean()
  sickReportRequired!: boolean;

  @IsBoolean()
  emergencyProofRequired!: boolean;

  @IsBoolean()
  adminApproval!: boolean;

  @IsArray()
  @ArrayMinSize(1, { message: 'Keep at least one leave type available.' })
  @IsIn(LEAVE_TYPES, { each: true, message: 'Choose leave types from the list.' })
  leaveTypes!: LeaveType[];

  @IsArray()
  @ArrayMaxSize(20, { message: 'Keep at most 20 policies.' })
  @ValidateNested({ each: true })
  @Type(() => LeavePolicyDto)
  policies!: LeavePolicyDto[];
}
