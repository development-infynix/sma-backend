import { Type } from 'class-transformer';
import { IsBoolean, IsDefined, IsInt, IsOptional, Matches, Max, Min, ValidateIf, ValidateNested } from 'class-validator';

export class PointsMonthDto {
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Give the month as YYYY-MM.' })
  month?: string;
}

/** On needs points; off may keep them for later. */
export class ApplicationRuleDto {
  @IsBoolean()
  on!: boolean;

  @ValidateIf((rule: ApplicationRuleDto) => rule.on || rule.points !== null)
  @IsInt({ message: 'Points are a whole number.' })
  @Min(1, { message: 'Points are at least 1.' })
  @Max(10_000, { message: 'Points are at most 10000.' })
  points!: number | null;
}

/** PUT /points/applications (admin). */
export class ApplicationsDto {
  @IsDefined()
  @ValidateNested()
  @Type(() => ApplicationRuleDto)
  approval!: ApplicationRuleDto;

  @IsDefined()
  @ValidateNested()
  @Type(() => ApplicationRuleDto)
  target!: ApplicationRuleDto;
}

export class PointsHistoryDto extends PointsMonthDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;
}
