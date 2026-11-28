import { HttpException, HttpStatus } from '@nestjs/common';
import type { Actor, Role } from '../auth/actor.js';
import { ErrorCodes } from './codes.js';

export function scopeSalonIds(actor: Actor): string[] {
  return actor.salonIds;
}

export function assertSalonAccess(actor: Actor, salonId: string): void {
  if (!actor.salonIds.includes(salonId)) {
    throw new HttpException(
      { code: ErrorCodes.OUT_OF_SCOPE, message: 'This salon is outside your scope.' },
      HttpStatus.FORBIDDEN,
    );
  }
}

export function assertRole(actor: Actor, ...roles: Role[]): void {
  if (!roles.includes(actor.role)) {
    throw new HttpException(
      { code: ErrorCodes.FORBIDDEN, message: 'You do not have permission to do this.' },
      HttpStatus.FORBIDDEN,
    );
  }
}
