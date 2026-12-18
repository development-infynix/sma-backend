import { Body, Controller, Delete, Get, HttpCode, HttpException, HttpStatus, Param, ParseIntPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Actor } from '../auth/actor.js';
import { TickManyDto } from '../checklists/checklist.dto.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { ErrorCodes } from '../common/codes.js';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { CreateDeepCleansDto, ListDeepCleansDto, RedoDeepCleanDto, SaveDeepCleanSettingsDto, SubmitDeepCleanDto } from './deepclean.dto.js';
import { DeepCleanService, PHOTO_MAX_BYTES } from './deepclean.service.js';

/** Deep cleans. Everyone with the menu reads their salons'; only admin and cluster managers create them. */
@Controller('deepclean')
@Menus('deepclean')
@Roles('admin', 'cluster', 'manager', 'staff')
export class DeepCleanController {
  constructor(private readonly deepCleans: DeepCleanService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: ListDeepCleansDto) {
    return this.deepCleans.list(actor, query.view ?? 'open', query.page ?? 1);
  }

  @Get('settings')
  @Roles('admin')
  settings() {
    return this.deepCleans.settings();
  }

  @Put('settings')
  @Roles('admin')
  saveSettings(@Body() input: SaveDeepCleanSettingsDto) {
    return this.deepCleans.saveSettings(input);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.deepCleans.get(actor, id);
  }

  @Post()
  @Roles('admin', 'cluster')
  create(@CurrentActor() actor: Actor, @Body() input: CreateDeepCleansDto) {
    return this.deepCleans.create(actor, input);
  }

  @Delete(':id')
  @Roles('admin', 'cluster')
  remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.deepCleans.remove(actor, id);
  }

  @Patch(':id/items')
  @Roles('manager')
  tick(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: TickManyDto) {
    return this.deepCleans.tick(actor, id, input.items);
  }

  /** Multipart, one part named `file`, at most 10 MB. A pair: its before and after photo, numbered from 1. */
  @Post(':id/photos/:pair/:side')
  @Roles('manager')
  async photo(
    @CurrentActor() actor: Actor,
    @Param('id') id: string,
    @Param('pair', ParseIntPipe) pair: number,
    @Param('side') side: string,
    @Req() request: FastifyRequest,
  ) {
    const invalid = (message: string) => new HttpException({ code: ErrorCodes.VALIDATION, message }, HttpStatus.BAD_REQUEST);
    if (pair < 1 || pair > 100_000) throw invalid('Pairs are numbered from 1.');
    if (side !== 'before' && side !== 'after') throw invalid('The photo is before or after.');
    if (!request.isMultipart()) throw invalid('Send a multipart file part named file.');
    try {
      const file = await request.file({ limits: { fileSize: PHOTO_MAX_BYTES, files: 1 } });
      if (!file || file.fieldname !== 'file') throw invalid('Send a multipart file part named file.');
      return await this.deepCleans.photo(actor, id, pair, side, { buffer: await file.toBuffer(), filename: file.filename });
    } catch (error) {
      if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') {
        throw new HttpException({ code: ErrorCodes.FILE_TOO_LARGE, message: 'A photo can be at most 10 MB.' }, HttpStatus.PAYLOAD_TOO_LARGE);
      }
      throw error;
    }
  }

  @Delete(':id/photos/:pair')
  @Roles('manager')
  removePair(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('pair', ParseIntPipe) pair: number) {
    return this.deepCleans.removePair(actor, id, pair);
  }

  @Post(':id/submit')
  @Roles('manager')
  @HttpCode(HttpStatus.OK)
  submit(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: SubmitDeepCleanDto) {
    return this.deepCleans.submit(actor, id, input.notes);
  }

  @Post(':id/approve')
  @Roles('admin', 'cluster')
  @HttpCode(HttpStatus.OK)
  approve(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.deepCleans.approve(actor, id);
  }

  @Post(':id/redo')
  @Roles('admin', 'cluster')
  @HttpCode(HttpStatus.OK)
  redo(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: RedoDeepCleanDto) {
    return this.deepCleans.redo(actor, id, input.note);
  }
}
