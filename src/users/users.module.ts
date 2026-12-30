import { Module } from '@nestjs/common';
import { PointsModule } from '../points/points.module.js';
import { SettingsLogModule } from '../settings-log/settings-log.module.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [SettingsLogModule, PointsModule],
  controllers: [UsersController],
  providers: [UsersService],
})
export class UsersModule {}
