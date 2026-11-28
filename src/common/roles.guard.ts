import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import type { Actor, Role } from '../auth/actor.js';
import { ALLOWED_ROLES } from './roles.decorator.js';
import { assertRole } from './scope.js';

type ActorRequest = FastifyRequest & { actor: Actor };

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<Role[]>(ALLOWED_ROLES, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles) return true;

    const request = context.switchToHttp().getRequest<ActorRequest>();
    assertRole(request.actor, ...roles);
    return true;
  }
}
