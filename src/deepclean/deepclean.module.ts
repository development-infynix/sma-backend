import { Module } from '@nestjs/common';
import { PointsModule } from '../points/points.module.js';
import { DeepCleanController } from './deepclean.controller.js';
import { DeepCleanService } from './deepclean.service.js';

@Module({
  imports: [PointsModule],
  controllers: [DeepCleanController],
  providers: [DeepCleanService],
  exports: [DeepCleanService],
})
export class DeepCleanModule {}
