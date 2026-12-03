import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { TickDto, TickManyDto } from '../checklists/checklist.dto.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { ListDaysDto } from './list-days.dto.js';
import { RecordsService } from './records.service.js';

/** Salon days of the plain checklist. Admin and managers read; the salon's manager fills in. */
@Controller('records')
@Menus('checklists')
@Roles('admin', 'cluster', 'manager')
export class RecordsController {
  constructor(private readonly records: RecordsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: ListDaysDto) {
    return this.records.listDays(actor, query.salonIds?.split(','), query.from, query.to, query.month);
  }

  @Get(':salonId/:date')
  day(@CurrentActor() actor: Actor, @Param('salonId') salonId: string, @Param('date') date: string) {
    return this.records.getDay(actor, salonId, date);
  }

  @Patch(':salonId/:date/items')
  tickMany(
    @CurrentActor() actor: Actor,
    @Param('salonId') salonId: string,
    @Param('date') date: string,
    @Body() input: TickManyDto,
  ) {
    return this.records.tickMany(actor, salonId, date, input.items);
  }

  @Patch(':salonId/:date/items/:itemId')
  tick(
    @CurrentActor() actor: Actor,
    @Param('salonId') salonId: string,
    @Param('date') date: string,
    @Param('itemId') itemId: string,
    @Body() input: TickDto,
  ) {
    return this.records.tick(actor, salonId, date, itemId, input.checked);
  }

  @Post(':salonId/:date/submit')
  @HttpCode(HttpStatus.OK)
  submit(@CurrentActor() actor: Actor, @Param('salonId') salonId: string, @Param('date') date: string) {
    return this.records.submit(actor, salonId, date);
  }
}
