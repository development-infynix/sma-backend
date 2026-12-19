import { IsOptional, Matches } from 'class-validator';

/** GET /dashboard: this India month when left out. */
export class DashboardDto {
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must be YYYY-MM.' })
  month?: string;
}
