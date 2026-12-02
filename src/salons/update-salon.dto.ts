import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

type Raw = { value: unknown };
const trim = ({ value }: Raw) => (typeof value === 'string' ? value.trim() : value);
const trimUpper = ({ value }: Raw) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
/** Optional id: trimmed, and blank means "clear the allocation" (null). */
const clearable = ({ value }: Raw) => {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  return text === '' ? null : text;
};

/**
 * PATCH /salons/:id (scope.md §6.2): edit a salon. Admin only. Every field is
 * optional; only what is sent changes. Sending `null` (or a blank string) for
 * `managerId` / `clusterId` frees that allocation.
 */
export class UpdateSalonDto {
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'Enter a salon name.' })
  @MaxLength(80, { message: 'Salon name must be 80 characters or fewer.' })
  name?: string;

  @Transform(trimUpper)
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z0-9]{2,6}$/, { message: 'Code must be 2–6 letters or numbers.' })
  code?: string;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'Enter a location.' })
  @MaxLength(120, { message: 'Location must be 120 characters or fewer.' })
  location?: string;

  /** A salon manager who runs no other salon; null frees the salon. */
  @Transform(clearable)
  @IsOptional()
  @IsString()
  @MaxLength(64, { message: 'Choose a salon manager from the list.' })
  managerId?: string | null;

  /** A cluster manager; null frees the salon. */
  @Transform(clearable)
  @IsOptional()
  @IsString()
  @MaxLength(64, { message: 'Choose a cluster manager from the list.' })
  clusterId?: string | null;

  /** Opening hours, HH:MM; null or blank clears one. */
  @Transform(clearable)
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Enter the opening time as HH:MM.' })
  openTime?: string | null;

  @Transform(clearable)
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Enter the closing time as HH:MM.' })
  closeTime?: string | null;
}
