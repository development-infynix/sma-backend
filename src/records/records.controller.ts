import { BadRequestException, Body, Controller, Get, HttpCode, HttpException, HttpStatus, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Actor } from '../auth/actor.js';
import { SubmitListDto, TickDto, TickManyDto } from '../checklists/checklist.dto.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { ErrorCodes } from '../common/codes.js';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { ListDaysDto } from './list-days.dto.js';
import { PHOTO_MAX_BYTES, RecordsService } from './records.service.js';
import { RejectDayDto } from './reject-day.dto.js';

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

  /** Whoever's turn it is to approve may reject the day instead: a note and photos; final. */
  @Post(':salonId/:date/reject')
  @HttpCode(HttpStatus.OK)
  reject(@CurrentActor() actor: Actor, @Param('salonId') salonId: string, @Param('date') date: string, @Body() input: RejectDayDto) {
    return this.records.reject(actor, salonId, date, input.note, input.photos ?? []);
  }

  /** A rejection photo: multipart, one part named `file`, at most 10 MB; returns its key. */
  @Post('files')
  @Roles('admin', 'cluster')
  async upload(@CurrentActor() actor: Actor, @Req() request: FastifyRequest) {
    const missing = () =>
      new HttpException({ code: ErrorCodes.VALIDATION, message: 'Send a multipart file part named file.' }, HttpStatus.BAD_REQUEST);
    if (!request.isMultipart()) throw missing();
    try {
      const file = await request.file({ limits: { fileSize: PHOTO_MAX_BYTES, files: 1 } });
      if (!file || file.fieldname !== 'file') throw missing();
      return await this.records.upload(actor, { buffer: await file.toBuffer(), filename: file.filename });
    } catch (error) {
      if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') {
        throw new HttpException({ code: ErrorCodes.FILE_TOO_LARGE, message: 'A photo can be at most 10 MB.' }, HttpStatus.PAYLOAD_TOO_LARGE);
      }
      throw error;
    }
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
