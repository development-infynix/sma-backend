import { Module } from '@nestjs/common';
import { PointsController } from './points.controller.js';
import { PointsService } from './points.service.js';

@Module({
  controllers: [PointsController],
  providers: [PointsService],
})
export class PointsModule {}
