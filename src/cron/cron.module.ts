import { Module } from '@nestjs/common';
import { CalendarModule } from '../calendar/calendar.module.js';
import { PointsModule } from '../points/points.module.js';
import { CronController } from './cron.controller.js';

@Module({
  imports: [CalendarModule, PointsModule],
  controllers: [CronController],
})
export class CronModule {}
