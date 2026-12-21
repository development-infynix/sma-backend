import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class SaveDeepCleanSettingsDto {
  @IsBoolean()
  adminApproval!: boolean;

  /** Left out: as saved. */
  @IsOptional()
  @IsBoolean()
  clusterApproval?: boolean;

  @IsBoolean()
  photosRequired!: boolean;
}

/** One deep clean for each salon chosen, all on the same date. */
export class CreateDeepCleansDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Choose at least one salon.' })
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsString({ each: true })
  salonIds!: string[];

  @IsString()
  date!: string;

  /** Its own points; null: the default ones. */
  @ValidateIf((input: CreateDeepCleansDto) => input.points !== null)
  @IsInt({ message: 'Points are a whole number.' })
  @Min(1, { message: 'Points are at least 1.' })
  @Max(10_000, { message: 'Points are at most 10000.' })
  points!: number | null;

  /** What to tick, only for these deep cleans. */
  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one item to tick.' })
  @ArrayMaxSize(50, { message: 'At most 50 items.' })
  @Transform(({ value }: { value: unknown }) => (Array.isArray(value) ? value.map((text: unknown) => trim({ value: text })) : value))
  @IsString({ each: true })
  @MinLength(1, { each: true, message: 'Items cannot be empty.' })
  @MaxLength(200, { each: true, message: 'Items are at most 200 characters.' })
  items!: string[];
}

export class ListDeepCleansDto {
  @IsOptional()
  @IsIn(['open', 'done', 'all'])
  view?: 'open' | 'done' | 'all';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;
}

export class SubmitDeepCleanDto {
  @Transform(trim)
  @IsString()
  @MaxLength(1000, { message: 'The note is at most 1000 characters.' })
  notes!: string;
}

export class RedoDeepCleanDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Say what needs to be redone.' })
  @MaxLength(1000, { message: 'The note is at most 1000 characters.' })
  note!: string;
}
