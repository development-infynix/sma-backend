import { Body, Controller, Get, Param, Patch, Put, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { MonthDto, SalesSettingsDto, SaveTargetsDto } from './sales.dto.js';
import { SalesService } from './sales.service.js';

/** Targets and the Sales settings (sales-module.md §2.2): admin writes while a month is open; others read. */
@Controller('sales')
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  /** The closing day of a month's targets (S17), shown on the Targets tab. */
  @Get('settings')
  @Menus('sales:targets')
  @Roles('admin', 'cluster', 'manager')
  settings() {
    return this.sales.settings();
  }

  @Patch('settings')
  @Roles('admin')
  saveSettings(@CurrentActor() actor: Actor, @Body() input: SalesSettingsDto) {
    return this.sales.saveSettings(actor, input.targetCloseDay);
  }

  @Get('targets')
  @Menus('sales:targets')
  @Roles('admin', 'cluster', 'manager')
  targets(@CurrentActor() actor: Actor, @Query() query: MonthDto) {
    return this.sales.targets(actor, query.month);
  }

  /** A salon's manager and staff with their targets (S19), for its target drawer. */
  @Get('targets/:salonId/:month/roles')
  @Menus('sales:targets')
  @Roles('admin', 'cluster', 'manager')
  roles(@CurrentActor() actor: Actor, @Param('salonId') salonId: string, @Param('month') month: string) {
    return this.sales.roles(actor, salonId, month);
  }

  @Put('targets/:salonId/:month')
  @Roles('admin')
  saveTarget(
    @CurrentActor() actor: Actor,
    @Param('salonId') salonId: string,
    @Param('month') month: string,
    @Body() input: SaveTargetsDto,
  ) {
    return this.sales.saveTarget(actor, salonId, month, input);
  }
}
