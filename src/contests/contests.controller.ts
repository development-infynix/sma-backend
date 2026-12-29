import { Body, Controller, Delete, Get, HttpCode, HttpException, HttpStatus, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { ErrorCodes } from '../common/codes.js';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { ContestDto, ContestSettingsDto, DecideContestDto, ListContestsDto } from './contests.dto.js';
import { ContestsService, FILE_MAX_BYTES, MAX_FILES } from './contests.service.js';

const invalid = (message: string) => new HttpException({ code: ErrorCodes.VALIDATION, message }, HttpStatus.BAD_REQUEST);
const tooLarge = () =>
  new HttpException({ code: ErrorCodes.FILE_TOO_LARGE, message: 'A file can be at most 4 MB.' }, HttpStatus.PAYLOAD_TOO_LARGE);

/** Contests (docs/contests.md). The service decides who may host; admin and cluster managers check the work. */
@Controller('contests')
@Menus('contests')
@Roles('admin', 'cluster', 'manager', 'staff')
export class ContestsController {
  constructor(private readonly contests: ContestsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: ListContestsDto) {
    return this.contests.list(actor, query.view ?? 'live', query.page ?? 1);
  }

  @Get('settings')
  @Roles('admin')
  settings() {
    return this.contests.settings();
  }

  @Put('settings')
  @Roles('admin')
  saveSettings(@CurrentActor() actor: Actor, @Body() input: ContestSettingsDto) {
    return this.contests.saveSettings(actor, input);
  }

  @Delete('entries/:id')
  removeEntry(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contests.removeEntry(actor, id);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contests.get(actor, id);
  }

  @Post()
  @Roles('admin', 'cluster', 'manager')
  create(@CurrentActor() actor: Actor, @Body() input: ContestDto) {
    return this.contests.create(actor, input);
  }

  /** The whole contest, as POST. */
  @Patch(':id')
  @Roles('admin', 'cluster', 'manager')
  edit(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: ContestDto) {
    return this.contests.edit(actor, id, input);
  }

  /** A task's product image: multipart, one part named `file`, at most 4 MB. */
  @Post(':id/tasks/:taskId/image')
  @Roles('admin', 'cluster', 'manager')
  async setImage(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('taskId') taskId: string, @Req() request: FastifyRequest) {
    const missing = () => invalid('Send a multipart file part named file.');
    if (!request.isMultipart()) throw missing();
    try {
      const file = await request.file({ limits: { fileSize: FILE_MAX_BYTES, files: 1 } });
      if (!file || file.fieldname !== 'file') throw missing();
      return await this.contests.setImage(actor, id, taskId, { buffer: await file.toBuffer(), filename: file.filename });
    } catch (error) {
      if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw tooLarge();
      throw error;
    }
  }

  @Delete(':id/tasks/:taskId/image')
  @Roles('admin', 'cluster', 'manager')
  removeImage(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('taskId') taskId: string) {
    return this.contests.setImage(actor, id, taskId, null);
  }

  @Post(':id/end')
  @Roles('admin', 'cluster', 'manager')
  @HttpCode(HttpStatus.OK)
  end(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contests.end(actor, id);
  }

  @Delete(':id')
  @Roles('admin', 'cluster', 'manager')
  remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contests.remove(actor, id);
  }

  /** The caller joins, until the contest's participation closes. */
  @Post(':id/join')
  @Roles('manager', 'staff')
  @HttpCode(HttpStatus.OK)
  join(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contests.join(actor, id);
  }

  @Delete(':id/join')
  @Roles('manager', 'staff')
  leave(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contests.leave(actor, id);
  }

  /** Adds back someone the host removed. */
  @Post(':id/participants/:userId')
  @Roles('admin', 'cluster', 'manager')
  @HttpCode(HttpStatus.OK)
  addBack(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('userId') userId: string) {
    return this.contests.addBack(actor, id, userId);
  }

  @Delete(':id/participants/:userId')
  @Roles('admin', 'cluster', 'manager')
  removeParticipant(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('userId') userId: string) {
    return this.contests.removeParticipant(actor, id, userId);
  }

  /** The caller sends in the whole contest to be checked, once every task is done. */
  @Post(':id/submit')
  @Roles('manager', 'staff')
  @HttpCode(HttpStatus.OK)
  finish(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contests.finish(actor, id);
  }

  @Patch(':id/participants/:userId/decision')
  @Roles('admin', 'cluster')
  decide(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('userId') userId: string, @Body() input: DecideContestDto) {
    return this.contests.decide(actor, id, userId, input);
  }

  @Post(':id/verify-all')
  @Roles('admin', 'cluster')
  @HttpCode(HttpStatus.OK)
  verifyAll(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contests.verifyAll(actor, id);
  }

  /** The caller completed a task. Multipart: optional `note`, and up to 3 `file` parts, at most 4 MB in all (the host refuses requests over 4.5 MB). */
  @Post(':id/tasks/:taskId/entries')
  @Roles('manager', 'staff')
  async submit(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('taskId') taskId: string, @Req() request: FastifyRequest) {
    if (!request.isMultipart()) throw invalid('Send the work as a multipart form.');
    const fields = new Map<string, string>();
    const files: Array<{ buffer: Buffer; filename: string }> = [];
    try {
      for await (const part of request.parts({ limits: { fileSize: FILE_MAX_BYTES, files: MAX_FILES, fields: 1, fieldSize: 2000 } })) {
        if (part.type === 'field') {
          fields.set(part.fieldname, String(part.value));
          continue;
        }
        // Read either way, so the request can finish.
        const buffer = await part.toBuffer();
        if (part.fieldname !== 'file') throw invalid('Send the proof in parts named file.');
        files.push({ buffer, filename: part.filename });
      }
    } catch (error) {
      const { code } = error as { code?: string };
      if (code === 'FST_REQ_FILE_TOO_LARGE') throw tooLarge();
      if (code === 'FST_FILES_LIMIT') throw invalid(`Add at most ${MAX_FILES} files.`);
      if (code === 'FST_FIELDS_LIMIT') throw invalid('That form has too many fields.');
      throw error;
    }
    if (files.reduce((sum, file) => sum + file.buffer.length, 0) > FILE_MAX_BYTES) {
      throw new HttpException({ code: ErrorCodes.FILE_TOO_LARGE, message: 'The files can be at most 4 MB in all.' }, HttpStatus.PAYLOAD_TOO_LARGE);
    }
    return this.contests.submit(actor, id, taskId, (fields.get('note') ?? '').trim(), files);
  }
}
