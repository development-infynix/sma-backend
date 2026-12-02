import { Module } from '@nestjs/common';
import { SettingsLogModule } from '../settings-log/settings-log.module.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [SettingsLogModule],
  controllers: [UsersController],
  providers: [UsersService],
})
export class UsersModule {}
