import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthController } from './auth.controller.js';
import { BootstrapController } from './bootstrap.controller.js';
import { AuthService } from './auth.service.js';
import { LoginLimiter } from './login-limiter.js';
import { SessionGuard } from './session.guard.js';
import { SettingsLogModule } from '../settings-log/settings-log.module.js';
import { RolesGuard } from '../common/roles.guard.js';

@Module({
  imports: [SettingsLogModule],
  controllers: [AuthController, BootstrapController],
  providers: [
    AuthService,
    LoginLimiter,
    SessionGuard,
    RolesGuard,
    { provide: APP_GUARD, useExisting: SessionGuard },
    { provide: APP_GUARD, useExisting: RolesGuard },
  ],
})
export class AuthModule {}
