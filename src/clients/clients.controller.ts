import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { ClientImportsService } from './client-imports.service.js';
import {
  CreateClientDto,
  CreateImportDto,
  DeleteClientsDto,
  ImportBatchDto,
  ListClientsDto,
  PageDto,
  PaymentCountDto,
  UpdateClientDto,
} from './clients.dto.js';
import { ClientsService } from './clients.service.js';

/**
 * The client directory (clients-module.md §2.1): everyone with the Clients menu sees and adds;
 * managers also edit; admin also deletes. Admin always has the menu.
 */
@Controller('clients')
@Menus('clients')
@Roles('admin', 'cluster', 'manager', 'staff')
export class ClientsController {
  constructor(private readonly clients: ClientsService) {}

  @Get()
  list(@Query() query: ListClientsDto) {
    return this.clients.list(query);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.clients.get(id);
  }

  @Get(':id/history')
  history(@Param('id') id: string, @Query() query: PageDto) {
    return this.clients.history(id, query.page);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() input: CreateClientDto) {
    return this.clients.create(actor, input);
  }

  /** A selection of up to 100 (a POST, so no proxy drops a DELETE body). */
  @Post('delete')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  removeMany(@Body() input: DeleteClientsDto) {
    return this.clients.removeMany(input.ids);
  }

  /** How many payments a selection has, for the delete warnings (S15). */
  @Post('payment-count')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  paymentCount(@Body() input: PaymentCountDto) {
    return this.clients.paymentCount(input.ids);
  }

  @Patch(':id')
  @Roles('admin', 'cluster', 'manager')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: UpdateClientDto) {
    return this.clients.update(actor, id, input);
  }

  @Delete(':id')
  @Roles('admin')
  remove(@Param('id') id: string) {
    return this.clients.remove(id);
  }
}

/** Spreadsheet imports (§2.4): listed for everyone with the menu, run and deleted by admin. */
@Controller('client-imports')
@Menus('clients')
@Roles('admin')
export class ClientImportsController {
  constructor(private readonly imports: ClientImportsService) {}

  @Get()
  @Roles('admin', 'cluster', 'manager', 'staff')
  list() {
    return this.imports.list();
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() input: CreateImportDto) {
    return this.imports.create(actor, input);
  }

  @Post(':id/batches')
  @HttpCode(HttpStatus.OK)
  batch(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: ImportBatchDto) {
    return this.imports.addBatch(actor, id, input.rows as Array<Record<string, unknown>>);
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  complete(@Param('id') id: string) {
    return this.imports.finish(id, 'completed');
  }

  @Post(':id/fail')
  @HttpCode(HttpStatus.OK)
  fail(@Param('id') id: string) {
    return this.imports.finish(id, 'failed');
  }

  @Delete(':id/clients')
  removeClients(@Param('id') id: string) {
    return this.imports.removeClients(id);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.imports.remove(id);
  }
}
