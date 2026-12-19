import { Controller, Get, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { DashboardDto } from './dashboard.dto.js';
import { DashboardService } from './dashboard.service.js';

/** The dashboard (docs/dashboard.md): admin the chain, a cluster manager their salons; not a menu permission. */
@Controller('dashboard')
@Roles('admin', 'cluster')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  read(@CurrentActor() actor: Actor, @Query() query: DashboardDto) {
    return this.dashboard.read(actor, query.month);
  }
}
