import { Type } from 'class-transformer';
import { IsBoolean, IsDefined, IsIn, IsInt, IsOptional, Matches, Max, Min, ValidateIf, ValidateNested } from 'class-validator';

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

/** Custom needs points once on; otherwise they may be kept for later. */
export class RejectionRuleDto {
  @IsBoolean()
  on!: boolean;

  @IsIn(['checklist', 'custom'])
  use!: 'checklist' | 'custom';

  @ValidateIf((rule: RejectionRuleDto) => (rule.on && rule.use === 'custom') || rule.points !== null)
  @IsInt({ message: 'Points are a whole number.' })
  @Min(1, { message: 'Points are at least 1.' })
  @Max(10_000, { message: 'Points are at most 10000.' })
  points!: number | null;
}

export class ApprovalRuleDto extends ApplicationRuleDto {
  @IsDefined()
  @ValidateNested()
  @Type(() => RejectionRuleDto)
  rejection!: RejectionRuleDto;
}

/** Custom: each event has its own points, so these are not needed (and may be kept for later). */
export class DeepCleanRuleDto {
  @IsBoolean()
  on!: boolean;

  @IsBoolean()
  custom!: boolean;

  @ValidateIf((rule: DeepCleanRuleDto) => (rule.on && !rule.custom) || rule.points !== null)
  @IsInt({ message: 'Points are a whole number.' })
  @Min(1, { message: 'Points are at least 1.' })
  @Max(10_000, { message: 'Points are at most 10000.' })
  points!: number | null;
}

/** PUT /points/applications (admin). */
export class ApplicationsDto {
  @IsDefined()
  @ValidateNested()
  @Type(() => ApprovalRuleDto)
  approval!: ApprovalRuleDto;

  @IsDefined()
  @ValidateNested()
  @Type(() => ApplicationRuleDto)
  target!: ApplicationRuleDto;

  /** Left out: unchanged. */
  @IsOptional()
  @ValidateNested()
  @Type(() => DeepCleanRuleDto)
  deepClean?: DeepCleanRuleDto;
}

export class HikeDto {
  @IsBoolean()
  on!: boolean;

  @ValidateIf((hike: HikeDto) => hike.on || hike.stars !== null)
  @IsInt({ message: 'Stars are a whole number.' })
  @Min(1, { message: 'Stars are at least 1.' })
  @Max(1000, { message: 'Stars are at most 1000.' })
  stars!: number | null;
}

/** PUT /points/stars (admin). Points null: no stars are given. */
export class StarRuleDto {
  @ValidateIf((rule: StarRuleDto) => rule.points !== null)
  @IsInt({ message: 'Points are a whole number.' })
  @Min(1, { message: 'Points are at least 1.' })
  @Max(100_000, { message: 'Points are at most 100000.' })
  points!: number | null;

  @IsDefined()
  @ValidateNested()
  @Type(() => HikeDto)
  hike!: HikeDto;
}

export class PointsHistoryDto extends PointsMonthDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;
}
