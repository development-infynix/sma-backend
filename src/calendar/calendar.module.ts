import { Module } from '@nestjs/common';
import { CalendarController } from './calendar.controller.js';
import { CalendarService } from './calendar.service.js';
import { CalendarSweeper } from './calendar.sweeper.js';

@Module({
  controllers: [CalendarController],
  providers: [CalendarService, CalendarSweeper],
  exports: [CalendarService, CalendarSweeper],
})
export class CalendarModule {}
