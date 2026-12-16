import { Body, Controller, Delete, Get, HttpCode, HttpException, HttpStatus, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { ErrorCodes } from '../common/codes.js';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { CreateEventDto, EventActionDto, HistoryDto, ListEventsDto, PeopleDto, UpdateEventDto } from './calendar.dto.js';
import { CalendarService, IMAGE_MAX_BYTES } from './calendar.service.js';

/**
 * Tasks, meetings and announcements (calendar-module.md). Everyone with Calendar (tasks, meetings) or
 * Notices (announcements); the service keeps each to its types. Admin always.
 */
@Controller('calendar')
@Menus('calendar', 'notices')
@Roles('admin', 'cluster', 'manager', 'staff')
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: ListEventsDto) {
    return this.calendar.list(actor, query);
  }

  @Get('people')
  people(@CurrentActor() actor: Actor, @Query() query: PeopleDto) {
    return this.calendar.people(actor, query);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.calendar.get(actor, id);
  }

  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: HistoryDto) {
    return this.calendar.history(actor, id, query.page);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() input: CreateEventDto) {
    return this.calendar.create(actor, input);
  }

  /** An announcement image (§2.6): multipart, one part named `file`, at most 2 MB. */
  @Post('files')
  @Roles('admin', 'cluster', 'manager')
  async upload(@CurrentActor() actor: Actor, @Req() request: FastifyRequest) {
    const tooLarge = () =>
      new HttpException({ code: ErrorCodes.FILE_TOO_LARGE, message: 'An image can be at most 2 MB.' }, HttpStatus.PAYLOAD_TOO_LARGE);
    const missing = () =>
      new HttpException({ code: ErrorCodes.VALIDATION, message: 'Send a multipart file part named file.' }, HttpStatus.BAD_REQUEST);
    if (!request.isMultipart()) throw missing();
    try {
      const file = await request.file({ limits: { fileSize: IMAGE_MAX_BYTES, files: 1 } });
      if (!file || file.fieldname !== 'file') throw missing();
      return await this.calendar.upload(actor, { buffer: await file.toBuffer(), filename: file.filename });
    } catch (error) {
      if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw tooLarge();
      throw error;
    }
  }

  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: UpdateEventDto) {
    return this.calendar.update(actor, id, input);
  }

  @Post(':id/actions')
  @HttpCode(HttpStatus.OK)
  act(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: EventActionDto) {
    return this.calendar.act(actor, id, input);
  }

  /** The caller acknowledges an announcement made for them. */
  @Post(':id/acknowledge')
  @HttpCode(HttpStatus.OK)
  acknowledge(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.calendar.acknowledge(actor, id);
  }

  @Delete(':id')
  remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.calendar.remove(actor, id);
  }
}
