import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { PermissionsService } from './permissions.service.js';
import { SaveMenusDto } from './save-menus.dto.js';

/** Only the admin controls permissions (BR-42). */
@Controller('permissions')
@Roles('admin')
export class PermissionsController {
  constructor(private readonly permissions: PermissionsService) {}

  @Get()
  list() {
    return this.permissions.list();
  }

  @Put(':role')
  save(@CurrentActor() actor: Actor, @Param('role') role: string, @Body() input: SaveMenusDto) {
    return this.permissions.save(actor, role, input.menus, input.withNotices ?? false);
  }
}
