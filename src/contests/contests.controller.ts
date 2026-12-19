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

/** Contests (docs/contests.md). Admin and cluster managers run and check them; staff and salon managers take part. */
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
  @Roles('admin', 'cluster')
  create(@CurrentActor() actor: Actor, @Body() input: ContestDto) {
    return this.contests.create(actor, input);
  }

  /** The whole contest, as POST. */
  @Patch(':id')
  @Roles('admin', 'cluster')
  edit(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: ContestDto) {
    return this.contests.edit(actor, id, input);
  }

  @Post(':id/end')
  @Roles('admin', 'cluster')
  @HttpCode(HttpStatus.OK)
  end(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contests.end(actor, id);
  }

  @Delete(':id')
  @Roles('admin', 'cluster')
  remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contests.remove(actor, id);
  }

  @Post(':id/verify-all')
  @Roles('admin', 'cluster')
  @HttpCode(HttpStatus.OK)
  verifyAll(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contests.verifyAll(actor, id);
  }

  /** Multipart: `date`, `qty`, optional `note` and `userId`, and up to 3 `photo` parts of at most 10 MB. */
  @Post(':id/entries')
  @Roles('cluster', 'manager', 'staff')
  async submit(@CurrentActor() actor: Actor, @Param('id') id: string, @Req() request: FastifyRequest) {
    if (!request.isMultipart()) throw invalid('Send the work as a multipart form.');
    const fields = new Map<string, string>();
    const photos: Array<{ buffer: Buffer; filename: string }> = [];
    try {
      for await (const part of request.parts({ limits: { fileSize: PHOTO_MAX_BYTES, files: MAX_PHOTOS, fields: 4, fieldSize: 2000 } })) {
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
      if (code === 'FST_REQ_FILE_TOO_LARGE') {
        throw new HttpException({ code: ErrorCodes.FILE_TOO_LARGE, message: 'A photo can be at most 10 MB.' }, HttpStatus.PAYLOAD_TOO_LARGE);
      }
      if (code === 'FST_FILES_LIMIT') throw invalid(`Add at most ${MAX_PHOTOS} photos.`);
      if (code === 'FST_FIELDS_LIMIT') throw invalid('That form has too many fields.');
      throw error;
    }
    const qty = fields.get('qty') ?? '';
    return this.contests.submit(
      actor,
      id,
      {
        userId: fields.get('userId') || undefined,
        date: fields.get('date') ?? '',
        qty: /^\d{1,3}$/.test(qty) ? Number(qty) : 0,
        note: (fields.get('note') ?? '').trim(),
      },
      photos,
    );
  }
}
