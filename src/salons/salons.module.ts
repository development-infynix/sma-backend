import { Module } from '@nestjs/common';
import { PointsModule } from '../points/points.module.js';
import { SettingsLogModule } from '../settings-log/settings-log.module.js';
import { SalonsController } from './salons.controller.js';
import { SalonsService } from './salons.service.js';

@Module({
  imports: [SettingsLogModule, PointsModule],
  controllers: [SalonsController],
  providers: [SalonsService],
})
export class SalonsModule {}
