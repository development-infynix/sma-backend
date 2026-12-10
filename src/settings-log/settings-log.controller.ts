import { Controller, Get, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { assertMenu } from '../common/scope.js';
import { ListLogDto } from './list-log.dto.js';
import { SettingsLogService } from './settings-log.service.js';

/** Every role but HR may read (leave-module.md L18); the service limits what each one gets (BR-41). */
@Roles('admin', 'cluster', 'manager', 'staff')
@Controller('settings/logs')
export class SettingsLogController {
  constructor(private readonly log: SettingsLogService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: ListLogDto) {
    // Cluster managers use the hard-coded Settings view; salon managers need Staff.
    if (actor.role === 'manager') assertMenu(actor, 'staff');
    return this.log.list(actor, query.before, query.limit ?? 50);
  }
}
