import { Module } from '@nestjs/common';
import { PointsController } from './points.controller.js';
import { PointsService } from './points.service.js';
import { PointsSweeper } from './points.sweeper.js';

@Module({
  controllers: [PointsController],
  providers: [PointsService, PointsSweeper],
  exports: [PointsService, PointsSweeper],
})
export class PointsModule {}
