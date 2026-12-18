import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { PG_POOL } from '../db/tokens.js';
import { settleTargetPoints } from './applications.js';
import { settleStars } from './stars.js';

const SWEEP_INTERVAL_MS = 60_000;

/**
 * Every minute, the sales target points follow the sales, then points turn into stars (points.md). One job instead of a
 * call from every place that changes a payment, a target, a client, a team or gives points. Off in tests, which call
 * `sweep()` themselves.
 */
@Injectable()
export class PointsSweeper implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PointsSweeper.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    if (this.config.get<string>('NODE_ENV') === 'test') return;
    this.timer = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    // Do not keep the process alive just for the job.
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** False when it failed, or one is already running here. */
  async sweep(): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    try {
      const client = await this.pool.connect();
      try {
        await client.query('begin');
        await settleTargetPoints(client);
        await settleStars(client);
        await client.query('commit');
        return true;
      } catch (error) {
        await client.query('rollback').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      this.logger.error('target points sweep failed', error);
      return false;
    } finally {
      this.running = false;
    }
  }
}
