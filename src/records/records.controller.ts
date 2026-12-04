import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { SubmitListDto, TickDto, TickManyDto } from '../checklists/checklist.dto.js';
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
    const salonIds = query.salonIds?.split(',');
    if (query.limit !== undefined || query.before !== undefined) {
      if (query.from || query.to || query.month) {
        throw new BadRequestException('Use limit and before, or from, to and month, not both.');
      }
      return this.records.pageDays(actor, salonIds, query.limit ?? 100, query.before);
    }
    return this.records.listDays(actor, salonIds, query.from, query.to, query.month);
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

  /** Cluster manager, then admin, approve a submitted day. */
  @Post(':salonId/:date/approve')
  @HttpCode(HttpStatus.OK)
  approve(@CurrentActor() actor: Actor, @Param('salonId') salonId: string, @Param('date') date: string) {
    return this.records.approve(actor, salonId, date);
  }

  /** Each list is submitted on its own; the last one submits the day. */
  @Post(':salonId/:date/lists/:listId/submit')
  @HttpCode(HttpStatus.OK)
  submitList(
    @CurrentActor() actor: Actor,
    @Param('salonId') salonId: string,
    @Param('date') date: string,
    @Param('listId') listId: string,
    @Body() input: SubmitListDto,
  ) {
    return this.records.submitList(actor, salonId, date, listId, input.items);
  }
}
