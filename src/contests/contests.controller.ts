import { Body, Controller, Delete, Get, HttpCode, HttpException, HttpStatus, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { ErrorCodes } from '../common/codes.js';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { ContestDto, ContestMonthDto, ContestSettingsDto, DecideEntryDto, ListContestsDto } from './contests.dto.js';
import { ContestsService, MAX_PHOTOS, PHOTO_MAX_BYTES } from './contests.service.js';

const invalid = (message: string) => new HttpException({ code: ErrorCodes.VALIDATION, message }, HttpStatus.BAD_REQUEST);
const tooLarge = () =>
  new HttpException({ code: ErrorCodes.FILE_TOO_LARGE, message: 'A photo can be at most 10 MB.' }, HttpStatus.PAYLOAD_TOO_LARGE);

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

  @Get('mine')
  @Roles('manager', 'staff')
  mine(@CurrentActor() actor: Actor, @Query() query: ContestMonthDto) {
    return this.contests.mine(actor, query.month);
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

  @Patch('entries/:id/verify')
  @Roles('admin', 'cluster')
  decide(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: DecideEntryDto) {
    return this.contests.decide(actor, id, input.decision);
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

  /** The product's image: multipart, one part named `file`, at most 10 MB. */
  @Post(':id/image')
  @Roles('admin', 'cluster', 'manager')
  async setImage(@CurrentActor() actor: Actor, @Param('id') id: string, @Req() request: FastifyRequest) {
    const missing = () => invalid('Send a multipart file part named file.');
    if (!request.isMultipart()) throw missing();
    try {
      const file = await request.file({ limits: { fileSize: PHOTO_MAX_BYTES, files: 1 } });
      if (!file || file.fieldname !== 'file') throw missing();
      return await this.contests.setImage(actor, id, { buffer: await file.toBuffer(), filename: file.filename });
    } catch (error) {
      if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw tooLarge();
      throw error;
    }
  }

  @Delete(':id/image')
  @Roles('admin', 'cluster', 'manager')
  removeImage(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contests.setImage(actor, id, null);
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

  /** The caller joins, up to the contest's last day to. */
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

  @Post(':id/verify-all')
  @Roles('admin', 'cluster')
  @HttpCode(HttpStatus.OK)
  verifyAll(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contests.verifyAll(actor, id);
  }

  /** Multipart: `date`, `qty`, optional `note`, and up to 3 `photo` parts of at most 10 MB. */
  @Post(':id/entries')
  @Roles('manager', 'staff')
  async submit(@CurrentActor() actor: Actor, @Param('id') id: string, @Req() request: FastifyRequest) {
    if (!request.isMultipart()) throw invalid('Send the work as a multipart form.');
    const fields = new Map<string, string>();
    const photos: Array<{ buffer: Buffer; filename: string }> = [];
    try {
      for await (const part of request.parts({ limits: { fileSize: PHOTO_MAX_BYTES, files: MAX_PHOTOS, fields: 3, fieldSize: 2000 } })) {
        if (part.type === 'field') {
          fields.set(part.fieldname, String(part.value));
          continue;
        }
        // Read either way, so the request can finish.
        const buffer = await part.toBuffer();
        if (part.fieldname !== 'photo') throw invalid('Send photos in parts named photo.');
        photos.push({ buffer, filename: part.filename });
      }
    } catch (error) {
      const { code } = error as { code?: string };
      if (code === 'FST_REQ_FILE_TOO_LARGE') throw tooLarge();
      if (code === 'FST_FILES_LIMIT') throw invalid(`Add at most ${MAX_PHOTOS} photos.`);
      if (code === 'FST_FIELDS_LIMIT') throw invalid('That form has too many fields.');
      throw error;
    }
    const qty = fields.get('qty') ?? '';
    return this.contests.submit(
      actor,
      id,
      {
        date: fields.get('date') ?? '',
        qty: /^\d{1,3}$/.test(qty) ? Number(qty) : 0,
        note: (fields.get('note') ?? '').trim(),
      },
      photos,
    );
  }
}
