import { Controller, Get } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { UsersService } from './users.service.js';

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @Roles('admin', 'cluster')
  list(@CurrentActor() actor: Actor) {
    return this.users.list(actor);
  }
}
