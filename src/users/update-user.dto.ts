import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import type { Role } from '../auth/actor.js';

type Raw = { value: unknown };
const trim = ({ value }: Raw) => (typeof value === 'string' ? value.trim() : value);
const trimLower = ({ value }: Raw) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
/** Optional text: trimmed, and blank becomes null in the service (clears the field). */
const optional = (lower: boolean) => ({ value }: Raw) => {
  if (typeof value !== 'string') return value;
  const text = lower ? value.trim().toLowerCase() : value.trim();
  return text;
};

/**
 * PATCH /users/:id (scope.md §6.2): edit a person. Admin; managers for their own staff (BR-39). Every field is
 * optional; only the fields present in the body change. Password is not here —
 * resetting it is its own endpoint.
 */
export class UpdateUserDto {
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'Enter a name.' })
  @MaxLength(80, { message: 'Name must be 80 characters or fewer.' })
  name?: string;

  /** `admin` is only accepted for the admin account itself; the service decides. */
  @IsOptional()
  @IsIn(['admin', 'cluster', 'manager', 'staff', 'hr'], {
    message: 'Choose admin, cluster manager, salon manager, staff or HR.',
  })
  role?: Role;

  @Transform(trimLower)
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9._-]{3,32}$/, {
    message: 'Username must be 3–32 characters: letters, numbers, dot, dash or underscore.',
  })
  username?: string;

  /** Empty string clears the email (stored as null); a blank value skips the format check. */
  @Transform(optional(true))
  @IsOptional()
  @ValidateIf((dto: UpdateUserDto) => dto.email !== '')
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(254)
  email?: string;

  /** Empty string clears the phone (stored as null). */
  @Transform(optional(false))
  @IsOptional()
  @ValidateIf((dto: UpdateUserDto) => dto.phone !== '')
  @IsString()
  @MaxLength(20, { message: 'Phone must be 20 characters or fewer.' })
  phone?: string;

  /** Staff only: the salon they work at; null or blank leaves them without one. */
  @Transform(({ value }: Raw) => (typeof value === 'string' ? value.trim() || null : value))
  @IsOptional()
  @IsString()
  @MaxLength(64, { message: 'Choose a salon from the list.' })
  salonId?: string | null;
}
