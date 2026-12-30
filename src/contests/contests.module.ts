import { Module } from '@nestjs/common';
import { PointsModule } from '../points/points.module.js';
import { SettingsLogModule } from '../settings-log/settings-log.module.js';
import { ContestsController } from './contests.controller.js';
import { ContestsService } from './contests.service.js';

@Module({
  imports: [SettingsLogModule, PointsModule],
  controllers: [ContestsController],
  providers: [ContestsService],
  exports: [ContestsService],
})
export class ContestsModule {}
