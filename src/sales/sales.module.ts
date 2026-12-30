import { Module } from '@nestjs/common';
import { PointsModule } from '../points/points.module.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { SalesController } from './sales.controller.js';
import { SalesService } from './sales.service.js';

@Module({
  imports: [PointsModule],
  controllers: [SalesController, PaymentsController],
  providers: [SalesService, PaymentsService],
  exports: [SalesService],
})
export class SalesModule {}
