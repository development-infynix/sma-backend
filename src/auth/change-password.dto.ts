import { IsString, MaxLength, MinLength } from 'class-validator';
import { IsPolicyPassword } from './password-policy.js';

/** POST /auth/password: someone changing their own password. */
export class ChangePasswordDto {
  @IsString({ message: 'Enter your current password.' })
  @MinLength(1, { message: 'Enter your current password.' })
  @MaxLength(200, { message: 'That is not your current password.' })
  currentPassword!: string;

  @IsString()
  @IsPolicyPassword()
  newPassword!: string;
}
