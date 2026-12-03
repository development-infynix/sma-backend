import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CurrentActor } from '../common/actor.decorator.js';
import { Public } from '../common/public.decorator.js';
import type { Actor } from './actor.js';
import { AuthService } from './auth.service.js';
import {
  clearSessionCookie,
  sessionCookieName,
  setSessionCookie,
} from './cookie.js';
import { ChangePasswordDto } from './change-password.dto.js';
import { LoginDto } from './login.dto.js';

type SessionRequest = FastifyRequest & { sessionId: string };

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
  ) {}

  @Post('login')
  @Public()
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() input: LoginDto,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { token, user } = await this.auth.login(
      input.username,
      input.password,
      request.ip,
      request.headers['user-agent'],
    );
    const cookieName = sessionCookieName(this.config.get<string>('SESSION_COOKIE_NAME'));
    const secure = this.config.get<string>('NODE_ENV') === 'production';
    reply.header('Set-Cookie', setSessionCookie(token, cookieName, secure));
    return { user };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(
    @CurrentActor() actor: Actor,
    @Req() request: SessionRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const cookieName = sessionCookieName(this.config.get<string>('SESSION_COOKIE_NAME'));
    const secure = this.config.get<string>('NODE_ENV') === 'production';
    await this.auth.logout(actor, request.sessionId);
    reply.header('Set-Cookie', clearSessionCookie(cookieName, secure));
    return { ok: true };
  }

  /** Every role, whatever menus they have (BR-42). */
  @Post('password')
  @HttpCode(HttpStatus.OK)
  changePassword(
    @CurrentActor() actor: Actor,
    @Body() input: ChangePasswordDto,
    @Req() request: SessionRequest,
  ) {
    return this.auth.changePassword(
      actor,
      input.currentPassword,
      input.newPassword,
      request.sessionId,
      request.ip,
    );
  }

  @Get('me')
  me(@CurrentActor() actor: Actor) {
    return actor;
  }
}
