import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { allowedOrigins } from '../config/origins.js';
import { ErrorCodes } from '../common/codes.js';
import { PUBLIC_ROUTE } from '../common/public.decorator.js';
import { PG_POOL } from '../db/tokens.js';
import { hashSessionToken, readSessionCookie, sessionCookieName } from './cookie.js';
import { orderMenus } from '../permissions/menus.js';
import { isRole, type Actor, type Role } from './actor.js';

type SessionRow = {
  id: string;
  user_id: string;
  name: string;
  role: string;
  active: boolean;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
};

type AccessRow = { salonIds: string[]; menus: string[] };
type AuthRequest = FastifyRequest & { actor: Actor; sessionId: string };

function forbiddenOrigin(): HttpException {
  return new HttpException(
    { code: ErrorCodes.FORBIDDEN, message: 'A valid Origin or Referer is required.' },
    HttpStatus.FORBIDDEN,
  );
}

function unauthenticated(): HttpException {
  return new HttpException(
    { code: ErrorCodes.UNAUTHORIZED, message: 'Authentication is required.' },
    HttpStatus.UNAUTHORIZED,
  );
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
    @Inject(PG_POOL) private readonly pool: Pool,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const method = request.method.toUpperCase();

    if (method !== 'GET') this.assertSameOrigin(request);

    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const cookieName = sessionCookieName(this.config.get<string>('SESSION_COOKIE_NAME'));
    const token = readSessionCookie(request.headers.cookie, cookieName);
    if (!token) throw unauthenticated();

    const sessionId = hashSessionToken(token);
    const result = await this.pool.query<SessionRow>(
      `select s.id, s.user_id, u.name, u.role, u.active,
              s.created_at, s.last_seen_at, s.expires_at
       from sessions s
       join users u on u.id = s.user_id
       where s.id = $1`,
      [sessionId],
    );
    const session = result.rows[0];
    if (!session) throw unauthenticated();

    const now = Date.now();
    const createdAt = new Date(session.created_at).getTime();
    const lastSeenAt = new Date(session.last_seen_at).getTime();
    const expiresAt = new Date(session.expires_at).getTime();
    const expired =
      !session.active ||
      expiresAt <= now ||
      now - createdAt >= 12 * 60 * 60 * 1000 ||
      now - lastSeenAt >= 4 * 60 * 60 * 1000;

    if (expired) {
      await this.pool.query('delete from sessions where id = $1', [sessionId]);
      throw unauthenticated();
    }

    if (!isRole(session.role)) throw unauthenticated();

    const touchBefore = new Date(now - 5 * 60 * 1000);
    const accessResult = await this.pool.query<AccessRow>(
      `with touched as (
         update sessions
         set last_seen_at = $2
         where id = $1 and last_seen_at <= $3
         returning id
       )
       select array(
                select id
                from salons
                where archived = false
                  and (
                    $4 = 'admin'
                    or ($4 = 'cluster' and cluster_id = $5)
                    or ($4 = 'manager' and manager_id = $5)
                    or ($4 = 'staff' and id = (select salon_id from users where id = $5))
                  )
                order by id
              ) as "salonIds",
              array(select menu from role_menus where role = $4) as menus`,
      [sessionId, new Date(now), touchBefore, session.role, session.user_id],
    );
    const { salonIds, menus } = accessResult.rows[0]!;
    const role: Role = session.role;

    request.actor = {
      id: session.user_id,
      name: session.name,
      role,
      salonIds,
      clusterSalonIds: role === 'cluster' ? salonIds : [],
      menus: orderMenus(menus),
    };
    request.sessionId = sessionId;

    return true;
  }

  private assertSameOrigin(request: FastifyRequest): void {
    const allowed = allowedOrigins(this.config.get<string>('CORS_ORIGINS'));
    const allowedSet = new Set(Array.isArray(allowed) ? allowed : [allowed]);
    const origin = request.headers.origin;
    const referer = request.headers.referer;
    let requestOrigin: string | undefined;

    if (origin) {
      requestOrigin = origin;
    } else if (referer) {
      try {
        requestOrigin = new URL(referer).origin;
      } catch {
        throw forbiddenOrigin();
      }
    }

    if (!requestOrigin || !allowedSet.has(requestOrigin)) throw forbiddenOrigin();
  }
}
