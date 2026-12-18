import { Controller, Get, Param, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { PointsMonthDto } from './points.dto.js';
import { PointsService } from './points.service.js';

/**
 * Points (points.md), the Rewards screen. Everyone but admin earns them and reads their own; admin,
 * cluster managers and salon managers also read the people of their salons.
 */
@Controller('points')
@Roles('cluster', 'manager', 'staff', 'hr')
export class PointsController {
  constructor(private readonly points: PointsService) {}

  @Get('mine')
  mine(@CurrentActor() actor: Actor, @Query() query: PointsMonthDto) {
    return this.points.mine(actor, query.month);
  }

  @Get('rules')
  @Roles('admin', 'cluster', 'manager', 'staff')
  rules() {
    return this.points.rules();
  }

  @Get('people')
  @Roles('admin', 'cluster', 'manager')
  people(@CurrentActor() actor: Actor, @Query() query: PointsMonthDto) {
    return this.points.people(actor, query.month);
  }

  @Get('people/:userId')
  @Roles('admin', 'cluster', 'manager')
  person(@CurrentActor() actor: Actor, @Param('userId') userId: string, @Query() query: PointsMonthDto) {
    return this.points.person(actor, userId, query.month);
  }
}
