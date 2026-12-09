import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import type { Actor, Role } from '../auth/actor.js';
import type { PermissionKey } from '../permissions/menus.js';
import { REQUIRED_MENUS } from './menus.decorator.js';
import { ALLOWED_ROLES } from './roles.decorator.js';
import { assertMenu, assertRole } from './scope.js';

type ActorRequest = FastifyRequest & { actor: Actor };

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ALLOWED_ROLES, targets);
    const menus = this.reflector.getAllAndOverride<PermissionKey[] | undefined>(REQUIRED_MENUS, targets);

    const { actor } = context.switchToHttp().getRequest<ActorRequest>();
    if (roles) assertRole(actor, ...roles);
    if (menus) assertMenu(actor, ...menus);
    return true;
  }
}
