import { createHash, timingSafeEqual } from 'node:crypto';
import { Controller, Get, Headers, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CalendarSweeper } from '../calendar/calendar.sweeper.js';
import { Public } from '../common/public.decorator.js';
import { PointsSweeper } from '../points/points.sweeper.js';

const digest = (text: string) => createHash('sha256').update(text).digest();

/**
 * The background jobs on a host that freezes the app between requests (Vercel): its cron calls this with
 * `Authorization: Bearer <CRON_SECRET>`. Where the app keeps running, the jobs' own timers do the same work.
 */
@Controller('cron')
export class CronController {
  constructor(
    private readonly config: ConfigService,
    private readonly calendar: CalendarSweeper,
    private readonly points: PointsSweeper,
  ) {}

  @Get('sweep')
  @Public()
  async sweep(@Headers('authorization') authorization?: string) {
    const secret = this.config.get<string>('CRON_SECRET');
    if (!secret || !authorization || !timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`))) {
      throw new UnauthorizedException('Not allowed.');
    }
    const [tasksFailed, points] = await Promise.all([this.calendar.sweep(), this.points.sweep()]);
    return { tasksFailed, points };
  }
}
