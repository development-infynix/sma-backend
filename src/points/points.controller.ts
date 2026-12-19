import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { ApplicationsDto, PointsHistoryDto, PointsMonthDto, StarRuleDto, StarsQueryDto } from './points.dto.js';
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

  @Put('applications')
  @Roles('admin')
  saveApplications(@Body() input: ApplicationsDto) {
    return this.points.saveApplications(input);
  }

  @Get('stars')
  @Roles('admin', 'cluster', 'manager', 'staff')
  stars(@CurrentActor() actor: Actor, @Query() query: StarsQueryDto) {
    return this.points.stars(actor, query.q);
  }

  @Put('stars')
  @Roles('admin')
  saveStars(@CurrentActor() actor: Actor, @Body() input: StarRuleDto) {
    return this.points.saveStars(actor, input);
  }

  @Get('insights')
  @Roles('admin', 'cluster', 'manager')
  insights(@CurrentActor() actor: Actor, @Query() query: PointsMonthDto) {
    return this.points.insights(actor, query.month);
  }

  /** Without a month: every month. */
  @Get('people/:userId')
  @Roles('admin', 'cluster', 'manager')
  history(@CurrentActor() actor: Actor, @Param('userId') userId: string, @Query() query: PointsHistoryDto) {
    return this.points.history(actor, userId, query.month ?? null, query.page ?? 1);
  }
}
