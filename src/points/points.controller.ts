import { Controller, Get, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { PointsMonthDto } from './points.dto.js';
import { PointsService } from './points.service.js';

/** Points (points.md): everyone but admin earns them, so everyone but admin reads their own. */
@Controller('points')
@Roles('cluster', 'manager', 'staff', 'hr')
export class PointsController {
  constructor(private readonly points: PointsService) {}

  @Get('mine')
  mine(@CurrentActor() actor: Actor, @Query() query: PointsMonthDto) {
    return this.points.mine(actor, query.month);
  }
}
