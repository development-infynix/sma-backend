import { Module } from '@nestjs/common';
import { ChecklistsController } from './checklists.controller.js';
import { ChecklistsService } from './checklists.service.js';
import { RecordsController } from '../records/records.controller.js';
import { RecordsService } from '../records/records.service.js';

@Module({
  controllers: [ChecklistsController, RecordsController],
  providers: [ChecklistsService, RecordsService],
  exports: [RecordsService],
})
export class ChecklistsModule {}
