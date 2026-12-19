import { Module } from '@nestjs/common';
import { DeepCleanController } from './deepclean.controller.js';
import { DeepCleanService } from './deepclean.service.js';

@Module({
  controllers: [DeepCleanController],
  providers: [DeepCleanService],
  exports: [DeepCleanService],
})
export class DeepCleanModule {}
