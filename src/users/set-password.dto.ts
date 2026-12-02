import { IsString } from 'class-validator';
import { IsPolicyPassword } from '../auth/password-policy.js';

/** PATCH /users/:id/password (scope.md §6.2): set a new password. Admin only. */
export class SetPasswordDto {
  @IsString()
  @IsPolicyPassword()
  password!: string;
}
