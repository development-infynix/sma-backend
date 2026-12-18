import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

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
}

export class ListDeepCleansDto {
  @IsOptional()
  @IsIn(['open', 'done'])
  view?: 'open' | 'done';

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
