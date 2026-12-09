import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import type { Role } from '../auth/actor.js';
import { PaymentsService } from './payments.service.js';
import {
  CancelPaymentDto,
  ListPaymentsDto,
  PaymentPageDto,
  PickerDto,
  RecordPaymentDto,
  UpdatePaymentDto,
} from './sales.dto.js';

const EVERY_ROLE: Role[] = ['admin', 'cluster', 'manager', 'staff'];

/** Payments (sales-module.md §2.3, §2.5): the salon's people record; scope narrows every read and write. */
@Controller('sales/payments')
@Menus('sales:payments')
@Roles(...EVERY_ROLE)
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: ListPaymentsDto) {
    return this.payments.list(actor, query);
  }

  /** The client picker (S13); declared before `:id` so "clients" is not read as an id. */
  @Get('clients')
  picker(@Query() query: PickerDto) {
    return this.payments.picker(query.q);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.payments.get(actor, id);
  }

  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: PaymentPageDto) {
    return this.payments.history(actor, id, query.page);
  }

  @Post()
  record(@CurrentActor() actor: Actor, @Body() input: RecordPaymentDto) {
    return this.payments.record(actor, input);
  }

  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: UpdatePaymentDto) {
    return this.payments.update(actor, id, input);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: CancelPaymentDto) {
    return this.payments.cancel(actor, id, input.reason);
  }
}
