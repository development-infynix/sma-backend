import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import type { Role } from '../auth/actor.js';
import { IsPolicyPassword } from '../auth/password-policy.js';

type Raw = { value: unknown };
const trim = ({ value }: Raw) => (typeof value === 'string' ? value.trim() : value);
const trimLower = ({ value }: Raw) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
/** Optional text: trimmed, and blank becomes "not given" (stored as null). */
const optional = (lower: boolean) => ({ value }: Raw) => {
  if (typeof value !== 'string') return value;
  const text = lower ? value.trim().toLowerCase() : value.trim();
  return text === '' ? undefined : text;
};

/** POST /users (scope.md §6.2): create a person. Admin; managers for their own staff (BR-39). */
export class CreateUserDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter a name.' })
  @MaxLength(80, { message: 'Name must be 80 characters or fewer.' })
  name!: string;

  /** There is one head-office admin (seeded); new accounts are managers, staff or HR. */
  @IsIn(['cluster', 'manager', 'staff', 'hr'], {
    message: 'Choose cluster manager, salon manager, staff or HR. There is only one admin account.',
  })
  role!: Exclude<Role, 'admin'>;

  @Transform(trimLower)
  @IsString()
  @Matches(/^[a-z0-9._-]{3,32}$/, {
    message: 'Username must be 3–32 characters: letters, numbers, dot, dash or underscore.',
  })
  username!: string;

  @Transform(optional(true))
  @IsOptional()
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(254)
  email?: string;

  @Transform(optional(false))
  @IsOptional()
  @IsString()
  @MaxLength(20, { message: 'Phone must be 20 characters or fewer.' })
  phone?: string;

  /** Staff only: the salon they work at (checked in the service). */
  @Transform(optional(false))
  @IsOptional()
  @IsString()
  @MaxLength(64, { message: 'Choose a salon from the list.' })
  salonId?: string;

  @IsString()
  @IsPolicyPassword()
  password!: string;
}
