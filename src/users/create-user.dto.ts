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

/** POST /users (scope.md §6.2): create a person. Admin only. */
export class CreateUserDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter a name.' })
  @MaxLength(80, { message: 'Name must be 80 characters or fewer.' })
  name!: string;

  /** There is one head-office admin (seeded); new accounts are cluster or salon managers. */
  @IsIn(['cluster', 'manager'], {
    message: 'Choose cluster manager or salon manager. There is only one admin account.',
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

  @IsString()
  @IsPolicyPassword()
  password!: string;
}
