import { Module } from '@nestjs/common';
import { SettingsLogModule } from '../settings-log/settings-log.module.js';
import { PermissionsController } from './permissions.controller.js';
import { PermissionsService } from './permissions.service.js';

@Module({
  imports: [SettingsLogModule],
  controllers: [PermissionsController],
  providers: [PermissionsService],
})
export class PermissionsModule {}
