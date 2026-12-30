import { Module } from '@nestjs/common';
import { PointsModule } from '../points/points.module.js';
import { ChecklistsController } from './checklists.controller.js';
import { ChecklistsService } from './checklists.service.js';
import { RecordsController } from '../records/records.controller.js';
import { RecordsService } from '../records/records.service.js';

@Module({
  imports: [PointsModule],
  controllers: [ChecklistsController, RecordsController],
  providers: [ChecklistsService, RecordsService],
  exports: [RecordsService],
})
export class ChecklistsModule {}
