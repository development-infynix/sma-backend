import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put } from '@nestjs/common';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { ConfigDto, CreateListDto, ItemTextDto, ListNameDto, OrderDto, ItemPointsDto, SaveListDto } from './checklist.dto.js';
import { ChecklistsService } from './checklists.service.js';

/** The day's checklists. Managers read them; only admin edits. Never staff (BR-42 lock). */
@Controller('checklists')
@Menus('checklists')
export class ChecklistsController {
  constructor(private readonly checklists: ChecklistsService) {}

  @Get()
  @Roles('admin', 'cluster', 'manager')
  list() {
    return this.checklists.list();
  }

  /** When the day's checklist closes, when its approvals close (India time), and weekdays off. */
  @Get('config')
  @Roles('admin', 'cluster', 'manager')
  deadlines() {
    return this.checklists.deadlines();
  }

  @Put('config')
  @Roles('admin')
  saveDeadlines(@Body() input: ConfigDto) {
    return this.checklists.saveDeadlines({
      submitBy: input.submitBy ?? null,
      approveBy: input.approveBy ?? null,
      exemptDays: input.exemptDays ?? [],
      // Left out: unchanged.
      adminApproval: input.adminApproval,
      clusterApproval: input.clusterApproval,
    });
  }

  @Post()
  @Roles('admin')
  @HttpCode(HttpStatus.CREATED)
  create(@Body() input: CreateListDto) {
    return this.checklists.createList(input.name, input.items);
  }

  /** One checklist with its items and points, all or nothing (Rewards, Allocation). */
  @Put()
  @Roles('admin')
  saveList(@Body() input: SaveListDto) {
    return this.checklists.saveList(input);
  }

  @Put('order')
  @Roles('admin')
  orderLists(@Body() input: OrderDto) {
    return this.checklists.orderLists(input.ids);
  }

  @Patch('items/:itemId')
  @Roles('admin')
  renameItem(@Param('itemId') itemId: string, @Body() input: ItemTextDto) {
    return this.checklists.renameItem(itemId, input.text);
  }

  @Put('items/:itemId/points')
  @Roles('admin')
  setItemPoints(@Param('itemId') itemId: string, @Body() input: ItemPointsDto) {
    return this.checklists.setItemPoints(itemId, input.points);
  }

  @Delete('items/:itemId')
  @Roles('admin')
  deleteItem(@Param('itemId') itemId: string) {
    return this.checklists.deleteItem(itemId);
  }

  @Patch(':listId')
  @Roles('admin')
  rename(@Param('listId') listId: string, @Body() input: ListNameDto) {
    return this.checklists.renameList(listId, input.name);
  }

  @Delete(':listId')
  @Roles('admin')
  remove(@Param('listId') listId: string) {
    return this.checklists.deleteList(listId);
  }

  @Post(':listId/items')
  @Roles('admin')
  @HttpCode(HttpStatus.CREATED)
  addItem(@Param('listId') listId: string, @Body() input: ItemTextDto) {
    return this.checklists.addItem(listId, input.text);
  }

  @Put(':listId/order')
  @Roles('admin')
  orderItems(@Param('listId') listId: string, @Body() input: OrderDto) {
    return this.checklists.orderItems(listId, input.ids);
  }
}
