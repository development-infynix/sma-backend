import { Type } from 'class-transformer';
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
} from 'class-validator';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[\w-]{1,64}$/;

/** How the attachment changes: none (no attachment), a link, or (on edit) keep what is there. */
export const ATTACHMENT_MODES = ['none', 'url', 'file', 'keep'] as const;
export type AttachmentMode = (typeof ATTACHMENT_MODES)[number];

/** POST /reports and PATCH /reports/:id. Works are trimmed and checked by the service. */
export class ReportInputDto {
  @IsOptional()
  @Matches(DATE, { message: 'date must be a date (YYYY-MM-DD).' })
  date?: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one work.' })
  @ArrayMaxSize(100, { message: 'At most 100 works.' })
  @IsString({ each: true })
  @MaxLength(5000, { each: true, message: 'Each work can be at most 5000 characters.' })
  reports!: string[];

  @IsOptional()
  @IsIn(ATTACHMENT_MODES, { message: 'attachmentMode must be none, url or keep.' })
  attachmentMode?: AttachmentMode;

  @IsOptional()
  @IsString()
  @MaxLength(2048, { message: 'The link can be at most 2048 characters.' })
  attachmentUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  attachmentKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  attachmentName?: string;
}

/** GET /reports: a page of reports in scope, newest first. */
export class ListReportsDto {
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;

  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Matches(DATE, { message: 'date must be a date (YYYY-MM-DD).' })
  date?: string;

  @IsOptional()
  @Matches(ID, { message: 'userId must be a user id.' })
  userId?: string;

  @IsOptional()
  @Matches(ID, { message: 'salonId must be a salon id.' })
  salonId?: string;
}

/** GET /reports/people: the person filter. */
export class PeopleDto {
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

/** PATCH /reports/settings (admin). Left out: unchanged. */
export class ReportSettingsDto {
  @IsOptional()
  @IsBoolean()
  approvalsEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  disableLateSubmission?: boolean;

  /** India time (HH:MM) after which a report is late; empty or null: no due time. */
  @IsOptional()
  @Matches(/^(([01]\d|2[0-3]):[0-5]\d)?$/, { message: 'Use a time like 18:00.' })
  dueTime?: string | null;

  @IsOptional()
  @IsString()
  chainStaff?: string;

  @IsOptional()
  @IsString()
  chainManager?: string;

  @IsOptional()
  @IsString()
  chainCluster?: string;

  @IsOptional()
  @IsString()
  reportChainStaff?: string;

  @IsOptional()
  @IsString()
  reportChainManager?: string;

  @IsOptional()
  @IsString()
  reportChainCluster?: string;

  /** The shared days off (also the checklist's): weekdays 0 Sunday … 6, at most 6. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6, { message: 'At least one day a week must be a working day.' })
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  daysOff?: number[];
}

