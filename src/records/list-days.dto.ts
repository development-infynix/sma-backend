import { Type } from 'class-transformer';
import { IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** GET /records: salon days in scope; defaults to every salon in scope and the last 7 days. */
export class ListDaysDto {
  /** Comma-separated salon ids, e.g. `s1,s2`. */
  @IsOptional()
  @Matches(/^[\w-]+(,[\w-]+){0,99}$/, { message: 'salonIds must be salon ids separated by commas.' })
  salonIds?: string;

  /** One month per page, e.g. 2026-11; from and to then narrow it. */
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must be YYYY-MM.' })
  month?: string;

  @IsOptional()
  @Matches(DATE, { message: 'from must be a date (YYYY-MM-DD).' })
  from?: string;

  @IsOptional()
  @Matches(DATE, { message: 'to must be a date (YYYY-MM-DD).' })
  to?: string;

  /**
   * Paging: about this many cards (salon days) per page, the newest first. The page holds as
   * many whole days as fit; `before` (the last page's `nextBefore`) continues it.
   */
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Matches(DATE, { message: 'before must be a date (YYYY-MM-DD).' })
  before?: string;
}
