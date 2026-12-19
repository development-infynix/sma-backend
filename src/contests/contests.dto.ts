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
} from 'class-validator';
import type { Kind, Period } from './pockets.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A new contest, or the whole of an edited one. */
export class ContestDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Give the contest a name.' })
  @MaxLength(100, { message: 'The name is at most 100 characters.' })
  title!: string;

  @IsIn(['product', 'service'])
  kind!: Kind;

  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Say which product or service it is.' })
  @MaxLength(100, { message: 'The product or service is at most 100 characters.' })
  item!: string;

  @IsInt({ message: 'The target is a whole number.' })
  @Min(1, { message: 'The target is at least 1.' })
  @Max(9999, { message: 'The target is at most 9999.' })
  targetQty!: number;

  @IsIn(['week', 'contest'])
  period!: Period;

  @IsArray()
  @ArrayMinSize(1, { message: 'Choose at least one day of the week.' })
  @ArrayMaxSize(7)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  days!: number[];

  @Matches(DAY, { message: 'Use a real date (YYYY-MM-DD).' })
  startDate!: string;

  @Matches(DAY, { message: 'Use a real date (YYYY-MM-DD).' })
  endDate!: string;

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
  @IsIn(['live', 'all'])
  view?: 'live' | 'all';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  page?: number;
}

export class ContestMonthDto {
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Give the month as YYYY-MM.' })
  month?: string;
}

export class DecideEntryDto {
  @IsIn(['verified', 'rejected'])
  decision!: 'verified' | 'rejected';
}

export class ContestSettingsDto {
  @IsBoolean()
  managersSubmit!: boolean;

  @IsBoolean()
  clusterSubmit!: boolean;

  @IsBoolean()
  photoRequired!: boolean;

  @IsBoolean()
  billRequired!: boolean;
}
