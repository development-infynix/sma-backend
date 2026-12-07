import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { assertMenu } from '../common/scope.js';
import { CreateUserDto } from './create-user.dto.js';
import { SetActiveDto } from './set-active.dto.js';
import { SetPasswordDto } from './set-password.dto.js';
import { UpdateUserDto } from './update-user.dto.js';
import { UsersService } from './users.service.js';

type SessionRequest = FastifyRequest & { sessionId: string };

/**
 * Admin manages everyone; cluster managers use the hard-coded Settings view, while salon
 * managers need the Staff menu. The service checks the target scope, not the caller alone.
 */
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @Roles('admin', 'cluster', 'manager')
  list(@CurrentActor() actor: Actor) {
    this.assertAccess(actor)
    return this.users.list(actor);
  }

  @Post()
  @Roles('admin', 'cluster', 'manager')
  @HttpCode(HttpStatus.CREATED)
  create(@CurrentActor() actor: Actor, @Body() input: CreateUserDto) {
    this.assertAccess(actor)
    return this.users.create(actor, input);
  }

  @Patch(':id')
  @Roles('admin', 'cluster', 'manager')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: UpdateUserDto) {
    this.assertAccess(actor)
    return this.users.update(actor, id, input);
  }

  /** Disable (cannot sign in, sessions ended, assignments kept) or enable an account. */
  @Patch(':id/active')
  @Roles('admin', 'cluster', 'manager')
  setActive(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: SetActiveDto) {
    this.assertAccess(actor)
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
    this.assertAccess(actor)
    return this.users.setPassword(actor, id, input.password, request.sessionId);
  }

  private assertAccess(actor: Actor) {
    if (actor.role !== 'cluster') assertMenu(actor, 'staff');
  }
}
