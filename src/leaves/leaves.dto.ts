import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  ValidateIf,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { LEAVE_TYPES } from '../db/schema/leaves.js';

const ID = /^[\w-]{1,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const blankToUndefined = ({ value }: { value: unknown }) =>
  typeof value === 'string' && value.trim() === '' ? undefined : typeof value === 'string' ? value.trim() : value;

export type LeaveType = (typeof LEAVE_TYPES)[number];
export const HALVES = ['full', 'first', 'second'] as const;
export type Half = (typeof HALVES)[number];
export const LEAVE_STATUSES = ['pending', 'hr_approved', 'approved', 'rejected', 'cancelled'] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];

/** POST /leaves (leave-module.md L3, L8, L11). */
export class ApplyLeaveDto {
  @IsIn(LEAVE_TYPES, { message: 'Choose a type.' })
  type!: LeaveType;

  @Matches(DATE, { message: 'Choose the From date.' })
  from!: string;

  @Matches(DATE, { message: 'Choose the To date.' })
  to!: string;

  @IsOptional()
  @IsIn(HALVES, { message: 'Choose full day, first half or second half.' })
  half?: Half;

  /** Optional for casual leave; the service requires it for every other type. */
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'The reason can be at most 1000 characters.' })
  reason?: string;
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
  @IsIn([...LEAVE_STATUSES, 'document', 'unapproved', 'all'], { message: 'Choose pending, document, hr_approved, approved, rejected, unapproved, cancelled or all.' })
  status?: LeaveStatus | 'document' | 'unapproved' | 'all';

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

  /** Off days touching these dates (both needed): who is away today, or this week. */
  @ValidateIf((o: ListLeavesDto) => o.to !== undefined || o.from !== undefined)
  @Matches(DATE, { message: 'from must be a date (YYYY-MM-DD).' })
  from?: string;

  @ValidateIf((o: ListLeavesDto) => o.to !== undefined || o.from !== undefined)
  @Matches(DATE, { message: 'to must be a date (YYYY-MM-DD).' })
  to?: string;

  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;
}

export class LeavePageDto {
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;
}

/** GET /leaves/people: HR and admin's Staffs tab. */
export class LeavePeopleDto extends LeavePageDto {
  @IsOptional()
  @Transform(blankToUndefined)
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @Matches(ID, { message: 'salonId must be a salon id.' })
  salonId?: string;
}

/** GET /leaves/people/:personId: one month of a person's off days. */
export class PersonLeavesDto extends LeavePageDto {
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must be YYYY-MM.' })
  month?: string;

  /** Every month's off days, newest first (the summary stays this month's). */
  @IsOptional()
  @IsIn(['true', 'false'])
  all?: 'true' | 'false';
}

/** POST /leaves/:id/worked-on: for comp off, the past day the applicant worked. */
export class LeaveWorkedOnDto {
  @Matches(DATE, { message: 'Choose the day you worked.' })
  date!: string;
}

export const ATTENDANCE_MARKS = ['onsite', 'unapproved'] as const;
export type AttendanceMark = (typeof ATTENDANCE_MARKS)[number];

/** POST /leaves/:id/attendance: after a rejection, was the person at work? */
export class LeaveAttendanceDto {
  @IsIn(ATTENDANCE_MARKS, { message: 'Choose onsite or unapproved.' })
  mark!: AttendanceMark;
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

  /** HR may hard-delete off days, as admin can. */
  @IsBoolean()
  hrCanDelete!: boolean;

  /** Casual leave a person may apply for per month; 0 = no limit. */
  @IsInt({ message: 'Casual leave per month must be a whole number.' })
  @Min(0, { message: 'Casual leave per month can be 0 to 31.' })
  @Max(31, { message: 'Casual leave per month can be 0 to 31.' })
  casualPerMonth!: number;

  @IsArray()
  @ArrayMinSize(1, { message: 'Keep at least one type available.' })
  @IsIn(LEAVE_TYPES, { each: true, message: 'Choose types from the list.' })
  leaveTypes!: LeaveType[];

}
