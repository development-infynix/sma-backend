import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { AuthModule } from './auth/auth.module.js';
import { HealthController } from './health/health.controller.js';
import { EnvelopeInterceptor } from './common/envelope.interceptor.js';
import { HttpExceptionFilter } from './common/http-exception.filter.js';
import { DatabaseModule } from './db/database.module.js';
import { CalendarModule } from './calendar/calendar.module.js';
import { CronModule } from './cron/cron.module.js';
import { ContestsModule } from './contests/contests.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { DeepCleanModule } from './deepclean/deepclean.module.js';
import { ClientsModule } from './clients/clients.module.js';
import { ChecklistsModule } from './checklists/checklists.module.js';
import { PermissionsModule } from './permissions/permissions.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { LeavesModule } from './leaves/leaves.module.js';
import { PointsModule } from './points/points.module.js';
import { SalesModule } from './sales/sales.module.js';
import { SalonsModule } from './salons/salons.module.js';
import { SettingsLogModule } from './settings-log/settings-log.module.js';
import { UsersModule } from './users/users.module.js';
import { StorageModule } from '@nestjs/storage';
import { storageOptions } from './storage/storage.options.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true }),
    StorageModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => storageOptions(config),
    }),
    DatabaseModule,
    AuthModule,
    UsersModule,
    SalonsModule,
    SettingsLogModule,
    PermissionsModule,
    ChecklistsModule,
    ReportsModule,
    CalendarModule,
    ClientsModule,
    SalesModule,
    LeavesModule,
    PointsModule,
    DeepCleanModule,
    ContestsModule,
    DashboardModule,
    CronModule,
  ],
  controllers: [HealthController],
  providers: [
    // Registered as providers (not useGlobal*) so they also cover Nest's
    // not-found path and get real dependency injection.
    { provide: APP_INTERCEPTOR, useClass: EnvelopeInterceptor },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
  ],
})
export class AppModule {}