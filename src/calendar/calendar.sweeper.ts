import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { PG_POOL } from '../db/tokens.js';
import { settleTasks } from './settle.js';

/** How often the job runs (calendar-module.md §2.3). */
export const SWEEP_INTERVAL_MS = 60_000;
/** The advisory lock that keeps two backend instances from sweeping at once (any fixed number). */
const SWEEP_LOCK = 7_310_001;

/**
 * The background job (D6, D8): every minute, holds whose date has passed return to their previous
 * status and open tasks past their deadline become failed, each logged by the system. Reads already
 * show both before the job runs; the job writes them down so History and the stored status agree.
 *
 * A transaction-level advisory lock means only one instance sweeps at a time, and the lock is let go
 * even if the process dies mid-sweep. Off in tests, which call `sweep()` themselves.
 */
@Injectable()
export class CalendarSweeper implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CalendarSweeper.name);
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

  /** One sweep. Returns the tasks settled, or null when another sweep (here or elsewhere) holds the lock. */
  async sweep(): Promise<number | null> {
    if (this.running) return null;
    this.running = true;
    const client = await this.pool.connect().catch((error: unknown) => {
      this.logger.error('calendar sweep could not connect', error);
      return null;
    });
    if (!client) {
      this.running = false;
      return null;
    }
    try {
      await client.query('begin');
      const lock = await client.query<{ locked: boolean }>('select pg_try_advisory_xact_lock($1) as locked', [SWEEP_LOCK]);
      if (!lock.rows[0]?.locked) {
        await client.query('rollback');
        return null;
      }
      const settled = await settleTasks(client, null);
      await client.query('commit');
      return settled;
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      this.logger.error('calendar sweep failed', error);
      return null;
    } finally {
      client.release();
      this.running = false;
    }
  }
}
