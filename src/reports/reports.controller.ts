import { Body, Controller, Delete, Get, HttpCode, HttpException, HttpStatus, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Actor } from '../auth/actor.js';
import { CurrentActor } from '../common/actor.decorator.js';
import { Menus } from '../common/menus.decorator.js';
import { Roles } from '../common/roles.decorator.js';
import { ListReportsDto, PeopleDto, ReportInputDto, ReportSettingsDto } from './reports.dto.js';
import { ReportsService } from './reports.service.js';

/** Daily work reports (reports-plan.md). Everyone with the Reports menu; admin always. */
@Controller('reports')
@Menus('reports')
@Roles('admin', 'cluster', 'manager', 'staff')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: ListReportsDto) {
    return this.reports.list(actor, query);
  }

  @Get('settings')
  settings(@CurrentActor() actor: Actor) {
    return this.reports.settings(actor);
  }

  @Patch('settings')
  @Roles('admin')
  saveSettings(@CurrentActor() actor: Actor, @Body() input: ReportSettingsDto) {
    return this.reports.saveSettings(actor, input);
  }

  @Get('people')
  @Roles('admin', 'cluster', 'manager')
  people(@CurrentActor() actor: Actor, @Query() query: PeopleDto) {
    return this.reports.people(actor, query);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.reports.get(actor, id);
  }

  @Post()
  @Roles('cluster', 'manager', 'staff')
  create(@CurrentActor() actor: Actor, @Body() input: ReportInputDto) {
    return this.reports.create(actor, input);
  }

  @Post('files')
  @Roles('cluster', 'manager', 'staff')
  async upload(@CurrentActor() actor: Actor, @Req() request: FastifyRequest) {
    if (!request.isMultipart()) {
      throw new HttpException({ code: 'VALIDATION', message: 'Send a multipart file part named file.' }, HttpStatus.BAD_REQUEST);
    }
    let file;
    try {
      file = await request.file({ limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
      if (!file || file.fieldname !== 'file') {
        throw new HttpException({ code: 'VALIDATION', message: 'Send a multipart file part named file.' }, HttpStatus.BAD_REQUEST);
      }
    } catch (error) {
      if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') {
        throw new HttpException({ code: 'FILE_TOO_LARGE', message: 'A report file can be at most 10 MB.' }, HttpStatus.PAYLOAD_TOO_LARGE);
      }
      throw error;
    }
    try {
      const buffer = await file.toBuffer();
      return await this.reports.upload(actor, {
        buffer,
        filename: file.filename,
        mime: file.mimetype,
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') {
        throw new HttpException({ code: 'FILE_TOO_LARGE', message: 'A report file can be at most 10 MB.' }, HttpStatus.PAYLOAD_TOO_LARGE);
      }
      throw error;
    }
  }

  @Patch(':id')
  @Roles('cluster', 'manager', 'staff')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() input: ReportInputDto) {
    return this.reports.update(actor, id, input);
  }

  @Delete(':id')
  @Roles('cluster', 'manager', 'staff')
  remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.reports.remove(actor, id);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @Roles('admin', 'cluster', 'manager')
  approve(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.reports.approve(actor, id);
  }
}
