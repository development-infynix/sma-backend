import { Type } from 'class-transformer';
import { IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

/** GET /settings/logs: newest first; `before` is the last page's `nextBefore`. */
export class ListLogDto {
  @IsOptional()
  @Matches(/^\d{1,18}$/, { message: 'before must be an entry id.' })
  before?: string;

  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
