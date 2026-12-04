import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { CreateUserDto } from './create-user.dto.js';
import { SetActiveDto } from './set-active.dto.js';
import { SetPasswordDto } from './set-password.dto.js';
import { UpdateUserDto } from './update-user.dto.js';
import { UsersService } from './users.service.js';

type SessionRequest = FastifyRequest & { sessionId: string };

/**
 * Admin manages everyone; cluster and salon managers only the staff of their own salons
 * (BR-39), and only while their role has the Staff or Salons menu (BR-42). The service checks the target, because the guard only knows the caller.
 */
@Controller('users')
@Menus('staff', 'salons')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @Roles('admin', 'cluster', 'manager')
  list(@CurrentActor() actor: Actor) {
    return this.users.list(actor);
  }

  @Post()
  @Roles('admin', 'cluster', 'manager')
  @HttpCode(HttpStatus.CREATED)
  create(@CurrentActor() actor: Actor, @Body() input: CreateUserDto) {
    return this.users.create(actor, input);
  }

  @Patch(':id')
  @Roles('admin', 'cluster', 'manager')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: UpdateUserDto) {
    return this.users.update(actor, id, input);
  }

  /** Disable (cannot sign in, sessions ended, assignments kept) or enable an account. */
  @Patch(':id/active')
  @Roles('admin', 'cluster', 'manager')
  setActive(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: SetActiveDto) {
    return this.users.setActive(actor, id, input.active);
  }

  /**
   * Set someone else's password. Signs them out everywhere. Your own goes through
   * POST /auth/password, which asks for the current one (gap 15).
   */
  @Patch(':id/password')
  @Roles('admin', 'cluster', 'manager')
  setPassword(
    @CurrentActor() actor: Actor,
    @Param('id') id: string,
    @Body() input: SetPasswordDto,
    @Req() request: SessionRequest,
  ) {
    return this.users.setPassword(actor, id, input.password, request.sessionId);
  }
}
