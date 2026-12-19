import { Module } from '@nestjs/common';
import { ChecklistsModule } from '../checklists/checklists.module.js';
import { ContestsModule } from '../contests/contests.module.js';
import { DeepCleanModule } from '../deepclean/deepclean.module.js';
import { SalesModule } from '../sales/sales.module.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';

@Module({
  imports: [SalesModule, ChecklistsModule, ContestsModule, DeepCleanModule],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
