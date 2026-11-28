import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import type { FastifyRequest } from 'fastify';

type ActorRequest = FastifyRequest & { actor: Actor };

export const CurrentActor = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Actor => {
    const request = context.switchToHttp().getRequest<ActorRequest>();
    return request.actor;
  },
);
