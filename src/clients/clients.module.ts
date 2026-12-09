import { Module } from '@nestjs/common';
import { ClientImportsService } from './client-imports.service.js';
import { ClientImportsController, ClientsController } from './clients.controller.js';
import { ClientsService } from './clients.service.js';

@Module({
  controllers: [ClientsController, ClientImportsController],
  providers: [ClientsService, ClientImportsService],
})
export class ClientsModule {}
