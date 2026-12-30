import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { PG_POOL } from '../db/tokens.js';
import { settleTargetPoints } from './applications.js';
import { settleStars } from './stars.js';

const DEFAULT_INTERVAL_MS = 30 * 60_000;
const SWEEP_DEBOUNCE_MS = 5_000;

/**
 * Settles the sales target points against the sales, then points into stars (points.md), soon after a
 * change that can affect either: payments, targets, awards, users and salons call `requestSweep`, and
 * calls in a burst share one sweep. A long interval is the safety net (a new month, a missed trigger).
 * Off in tests, which call `sweep()` themselves.
 */
@Injectable()
export class PointsSweeper implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PointsSweeper.name);
  private timer: NodeJS.Timeout | null = null;
  private pending: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    if (this.config.get<string>('NODE_ENV') === 'test') return;
    const interval = Number(this.config.get<string>('POINTS_SWEEP_INTERVAL_MS')) || DEFAULT_INTERVAL_MS;
    this.timer = setInterval(() => void this.sweep(), interval);
    // Do not keep the process alive just for the job.
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.pending) clearTimeout(this.pending);
    this.timer = null;
    this.pending = null;
  }

  /** A change that can affect target points or stars was saved; sweep once it settles. */
  requestSweep(): void {
    if (this.config.get<string>('NODE_ENV') === 'test') return;
    if (this.pending) return;
    this.pending = setTimeout(() => {
      this.pending = null;
      void this.sweep();
    }, SWEEP_DEBOUNCE_MS);
    this.pending.unref();
  }

  /** False when it failed, or one is already running here. */
  async sweep(): Promise<boolean> {
    if (this.running) {
      this.requestSweep();
      return false;
    }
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
