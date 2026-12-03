import { Controller, Get, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { assertMenu } from '../common/scope.js';
import { ListLogDto } from './list-log.dto.js';
import { SettingsLogService } from './settings-log.service.js';

/** Every role may read; the service limits what each one gets (BR-41). */
@Controller('settings/logs')
export class SettingsLogController {
  constructor(private readonly log: SettingsLogService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: ListLogDto) {
    // Managers open the log from Staff or Salons & Users (BR-42); staff only ever see their own.
    if (actor.role !== 'staff') assertMenu(actor, 'staff', 'salons');
    return this.log.list(actor, query.before, query.limit ?? 50);
  }
}
