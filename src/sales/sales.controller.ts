import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { CopyTargetsDto, MonthDto, SalesSettingsDto, TargetAmountsDto } from './sales.dto.js';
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

  @Put('targets/:salonId/:month')
  @Roles('admin')
  saveTarget(
    @CurrentActor() actor: Actor,
    @Param('salonId') salonId: string,
    @Param('month') month: string,
    @Body() input: TargetAmountsDto,
  ) {
    return this.sales.saveTarget(actor, salonId, month, input);
  }

  @Post('targets/copy')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  copy(@CurrentActor() actor: Actor, @Body() input: CopyTargetsDto) {
    return this.sales.copyTargets(actor, input.month);
  }
}
