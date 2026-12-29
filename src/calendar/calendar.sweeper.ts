import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../db/tokens.js';
import { settleTasks } from './settle.js';

/** The advisory lock that keeps two backend instances from sweeping at once (any fixed number). */
const SWEEP_LOCK = 7_310_001;

/**
 * Writes down what time has done to tasks (D6, D8): holds whose date has passed return to their
 * previous status and open tasks past their deadline become failed, each logged by the system.
 *
 * There is no timer: reads already derive both outcomes (see EFFECTIVE_STATUS in settle.ts), a
 * task's own action/edit settles it first, and reading its History settles it too — so the stored
 * status and log catch up when the task is next touched, with zero database work while idle.
 * This sweep is only the daily catch-all (the cron endpoint), for tasks nobody opens.
 *
 * A transaction-level advisory lock means only one instance sweeps at a time, and the lock is let go
 * even if the process dies mid-sweep.
 */
@Injectable()
export class CalendarSweeper {
  private readonly logger = new Logger(CalendarSweeper.name);
  private running = false;

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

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
