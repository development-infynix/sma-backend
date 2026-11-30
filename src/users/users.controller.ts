import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { CreateUserDto } from './create-user.dto.js';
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
}
