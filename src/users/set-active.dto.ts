import { IsBoolean } from 'class-validator';

/** PATCH /users/:id/active (scope.md §6.2): enable or disable an account. Admin only. */
export class SetActiveDto {
  @IsBoolean({ message: 'Send active as true or false.' })
  active!: boolean;
}
