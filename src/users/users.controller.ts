import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { CreateUserDto } from './create-user.dto.js';
import { SetActiveDto } from './set-active.dto.js';
import { UpdateUserDto } from './update-user.dto.js';
import { UsersService } from './users.service.js';

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @Roles('admin', 'cluster')
  list(@CurrentActor() actor: Actor) {
    return this.users.list(actor);
  }

  @Post()
  @Roles('admin')
  @HttpCode(HttpStatus.CREATED)
  create(@Body() input: CreateUserDto) {
    return this.users.create(input);
  }

  @Patch(':id')
  @Roles('admin')
  update(@Param('id') id: string, @Body() input: UpdateUserDto) {
    return this.users.update(id, input);
  }

  /** Disable (cannot sign in, sessions ended, salons freed) or enable an account. */
  @Patch(':id/active')
  @Roles('admin')
  setActive(@Param('id') id: string, @Body() input: SetActiveDto) {
    return this.users.setActive(id, input.active);
  }
}
