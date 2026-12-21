import { Controller, Get, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { DashboardDto } from './dashboard.dto.js';
import { DashboardService } from './dashboard.service.js';
import { MyDashboardService } from './my-dashboard.service.js';
import { SalonDashboardService } from './salon-dashboard.service.js';

/** The dashboard (docs/dashboard.md): admin the chain, a cluster manager their salons, a salon manager their salon's day, a staff member their own; not a menu permission. */
@Controller('dashboard')
@Roles('admin', 'cluster')
export class DashboardController {
  constructor(
    private readonly dashboard: DashboardService,
    private readonly salonDashboard: SalonDashboardService,
    private readonly myDashboard: MyDashboardService,
  ) {}

  @Get()
  read(@CurrentActor() actor: Actor, @Query() query: DashboardDto) {
    return this.dashboard.read(actor, query.month);
  }

  @Get('salon')
  @Roles('manager')
  salon(@CurrentActor() actor: Actor) {
    return this.salonDashboard.read(actor);
  }

  @Get('mine')
  @Roles('staff')
  mine(@CurrentActor() actor: Actor) {
    return this.myDashboard.read(actor);
  }
}
