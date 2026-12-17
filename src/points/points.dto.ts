import { IsOptional, Matches } from 'class-validator';

export class PointsMonthDto {
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Give the month as YYYY-MM.' })
  month?: string;
}
