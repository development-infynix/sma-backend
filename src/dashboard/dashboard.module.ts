import { Module } from '@nestjs/common';
import { CalendarModule } from '../calendar/calendar.module.js';
import { ChecklistsModule } from '../checklists/checklists.module.js';
import { ContestsModule } from '../contests/contests.module.js';
import { DeepCleanModule } from '../deepclean/deepclean.module.js';
import { LeavesModule } from '../leaves/leaves.module.js';
import { PointsModule } from '../points/points.module.js';
import { SalesModule } from '../sales/sales.module.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';
import { MyDashboardService } from './my-dashboard.service.js';
import { SalonDashboardService } from './salon-dashboard.service.js';

@Module({
  imports: [CalendarModule, SalesModule, ChecklistsModule, ContestsModule, DeepCleanModule, LeavesModule, PointsModule],
  controllers: [DashboardController],
  providers: [DashboardService, SalonDashboardService, MyDashboardService],
})
export class DashboardModule {}
