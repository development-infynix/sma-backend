import { Module } from '@nestjs/common';
import { SettingsLogController } from './settings-log.controller.js';
import { SettingsLogService } from './settings-log.service.js';

@Module({
  controllers: [SettingsLogController],
  providers: [SettingsLogService],
  exports: [SettingsLogService],
})
export class SettingsLogModule {}
