import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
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
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import type { Kind } from './progress.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class ContestTaskDto {
  /** One that is already in the contest; none: a new one. */
  @IsOptional()
  @IsString()
  id?: string;

  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Give each task its product or service.' })
  @MaxLength(100, { message: 'A task is at most 100 characters.' })
  title!: string;

  @IsInt({ message: 'The count is a whole number.' })
  @Min(1, { message: 'The count is at least 1.' })
  @Max(9999, { message: 'The count is at most 9999.' })
  targetQty!: number;
}

/** A new contest, or the whole of an edited one. */
export class ContestDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Give the contest a name.' })
  @MaxLength(100, { message: 'The name is at most 100 characters.' })
  title!: string;

  @IsIn(['product', 'service'])
  kind!: Kind;

  /** In the order shown. Images are sent on their own. */
  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one task.' })
  @ArrayMaxSize(20, { message: 'A contest has at most 20 tasks.' })
  @ValidateNested({ each: true })
  @Type(() => ContestTaskDto)
  tasks!: ContestTaskDto[];

  @Matches(DAY, { message: 'Use a real date (YYYY-MM-DD).' })
  startDate!: string;

  @Matches(DAY, { message: 'Use a real date (YYYY-MM-DD).' })
  endDate!: string;

  /** India time. */
  @Matches(CLOCK, { message: 'Choose the time it starts (HH:MM).' })
  startTime!: string;

  @Matches(CLOCK, { message: 'Choose the time it ends (HH:MM).' })
  endTime!: string;

  /** Until when people can join. */
  @Matches(DAY, { message: 'Choose until when people can participate.' })
  joinBy!: string;

  @Matches(CLOCK, { message: 'Choose the time participation closes (HH:MM).' })
  joinTime!: string;

  /** Paused; left out: not. */
  @IsOptional()
  @IsBoolean()
  onHold?: boolean;

  /** Its own points, 0 for none; null: the default ones. */
  @ValidateIf((input: ContestDto) => input.points !== null)
  @IsInt({ message: 'Points are a whole number.' })
  @Min(0, { message: 'Points are 0 or more.' })
  @Max(10_000, { message: 'Points are at most 10000.' })
  points!: number | null;

  @Transform(trim)
  @IsString()
  @MaxLength(1000, { message: 'The description is at most 1000 characters.' })
  description!: string;

  /** None: every salon (admin only). */
  @IsArray()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsString({ each: true })
  salonIds!: string[];
}

export class ListContestsDto {
  @IsOptional()
  @IsIn(['live', 'all', 'ended'])
  view?: 'live' | 'all' | 'ended';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  page?: number;
}

/** One person's whole contest. */
export class DecideContestDto {
  @IsIn(['verified', 'rejected'])
  decision!: 'verified' | 'rejected';

  /** Both only for a rejection. */
  @ValidateIf((input: DecideContestDto) => input.decision === 'rejected')
  @Transform(trim)
  @IsString({ message: 'Say why it is rejected.' })
  @MinLength(1, { message: 'Say why it is rejected.' })
  @MaxLength(500, { message: 'The reason is at most 500 characters.' })
  reason?: string;

  /** The tasks to do again. */
  @ValidateIf((input: DecideContestDto) => input.decision === 'rejected')
  @IsArray({ message: 'Choose the tasks that are not satisfactory.' })
  @ArrayMinSize(1, { message: 'Choose the tasks that are not satisfactory.' })
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsString({ each: true })
  taskIds?: string[];
}

export class ContestSettingsDto {
  @IsBoolean()
  clusterHost!: boolean;

  @IsBoolean()
  managersHost!: boolean;

  /** These three left out: as saved. */
  @IsOptional()
  @IsBoolean()
  clusterCheck?: boolean;

  @IsOptional()
  @IsBoolean()
  staffJoin?: boolean;

  @IsOptional()
  @IsBoolean()
  managersJoin?: boolean;

  @IsBoolean()
  proofRequired!: boolean;
}
