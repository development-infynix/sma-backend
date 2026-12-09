import { HttpException, HttpStatus } from '@nestjs/common';
import type { Actor, Role } from '../auth/actor.js';
import type { PermissionKey } from '../permissions/menus.js';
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

/** BR-42: the actor's role has at least one of these menus (or tabs). */
export function assertMenu(actor: Actor, ...menus: PermissionKey[]): void {
  if (actor.role === 'admin' || menus.some((menu) => actor.menus.includes(menu))) return;
  throw new HttpException(
    { code: ErrorCodes.FORBIDDEN, message: 'You do not have access to this menu.' },
    HttpStatus.FORBIDDEN,
  );
}

export function assertRole(actor: Actor, ...roles: Role[]): void {
  if (!roles.includes(actor.role)) {
    throw new HttpException(
      { code: ErrorCodes.FORBIDDEN, message: 'You do not have permission to do this.' },
      HttpStatus.FORBIDDEN,
    );
  }
}
