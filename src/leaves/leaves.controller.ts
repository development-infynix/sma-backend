import { Body, Controller, Delete, Get, HttpCode, HttpException, HttpStatus, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { ErrorCodes } from '../common/codes.js';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { ApplyLeaveDto, LeaveAttachDto, LeaveAttendanceDto, LeaveWorkedOnDto, LeaveNoteDto, LeavePageDto, LeavePeopleDto, PersonLeavesDto, LeaveSettingsDto, ListLeavesDto } from './leaves.dto.js';
import { LeavesService } from './leaves.service.js';

const tooLarge = () =>
  new HttpException({ code: ErrorCodes.FILE_TOO_LARGE, message: 'An attachment can be at most 10 MB.' }, HttpStatus.PAYLOAD_TOO_LARGE);
const noFile = () =>
  new HttpException({ code: ErrorCodes.VALIDATION, message: 'Send a multipart file part named file.' }, HttpStatus.BAD_REQUEST);

/** Leave applications (leave-module.md §2.4). Everyone with the Leaves menu; admin always. */
@Controller('leaves')
@Menus('leaves')
@Roles('admin', 'hr', 'cluster', 'manager', 'staff')
export class LeavesController {
  constructor(private readonly leaves: LeavesService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: ListLeavesDto) {
    return this.leaves.list(actor, query);
  }

  /** The leave policies: everyone with Leaves reads them. */
  @Get('policies')
  policies() {
    return this.leaves.settings();
  }

  @Patch('policies')
  @Roles('admin')
  savePolicies(@CurrentActor() actor: Actor, @Body() input: LeaveSettingsDto) {
    return this.leaves.saveSettings(actor, input);
  }

  /** Staffs tab: the people this person sees (L6), with this month's totals; 100 a page. */
  @Get('people')
  @Roles('admin', 'hr', 'cluster', 'manager')
  people(@CurrentActor() actor: Actor, @Query() query: LeavePeopleDto) {
    return this.leaves.people(actor, query);
  }

  /** One person's off days in a month (default this month), newest first; 100 a page. */
  @Get('people/:personId')
  @Roles('admin', 'hr', 'cluster', 'manager')
  personLeaves(@CurrentActor() actor: Actor, @Param('personId') personId: string, @Query() query: PersonLeavesDto) {
    return this.leaves.personLeaves(actor, personId, query.page ?? 1, query.month, query.all === 'true');
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.leaves.get(actor, id);
  }

  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: LeavePageDto) {
    return this.leaves.history(actor, id, query.page);
  }

  @Post('files')
  @Roles('hr', 'cluster', 'manager', 'staff')
  async upload(@CurrentActor() actor: Actor, @Req() request: FastifyRequest) {
    if (!request.isMultipart()) throw noFile();
    try {
      const file = await request.file({ limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
      if (!file || file.fieldname !== 'file') throw noFile();
      const buffer = await file.toBuffer();
      return await this.leaves.upload(actor, { buffer, filename: file.filename });
    } catch (error) {
      if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw tooLarge();
      throw error;
    }
  }

  @Post()
  @Roles('hr', 'cluster', 'manager', 'staff')
  apply(@CurrentActor() actor: Actor, @Body() input: ApplyLeaveDto) {
    return this.leaves.apply(actor, input);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @Roles('admin', 'hr')
  approve(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: LeaveNoteDto) {
    return this.leaves.decide(actor, id, true, input.note);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @Roles('admin', 'hr')
  reject(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: LeaveNoteDto) {
    return this.leaves.decide(actor, id, false, input.note);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: LeaveNoteDto) {
    return this.leaves.cancel(actor, id, input.note);
  }

  /** Comp off: the applicant picks the past day they worked. */
  @Post(':id/worked-on')
  @HttpCode(HttpStatus.OK)
  @Roles('hr', 'cluster', 'manager', 'staff')
  workedOn(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: LeaveWorkedOnDto) {
    return this.leaves.setWorkedOn(actor, id, input.date);
  }

  /** A fresh, short-lived download link for the attachment. */
  @Get(':id/file')
  fileUrl(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.leaves.fileUrl(actor, id);
  }

  /** After a rejection, HR or admin marks whether the person was at work. */
  @Post(':id/attendance')
  @HttpCode(HttpStatus.OK)
  @Roles('admin', 'hr')
  attendance(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: LeaveAttendanceDto) {
    return this.leaves.markAttendance(actor, id, input.mark);
  }

  /** Admin deletes an application for good (hard delete). */
  @Delete(':id')
  @Roles('admin', 'hr')
  remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.leaves.remove(actor, id);
  }

  /** The applicant adds a report (e.g. a medical certificate) to a waiting application. */
  @Post(':id/attachment')
  @HttpCode(HttpStatus.OK)
  @Roles('hr', 'cluster', 'manager', 'staff')
  attach(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: LeaveAttachDto) {
    return this.leaves.attach(actor, id, input);
  }
}
