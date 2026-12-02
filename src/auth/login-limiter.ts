import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCodes } from '../common/codes.js';

const WINDOW_MS = 60_000;
/** Failed sign-ins allowed per minute (scope.md M11: 10/min/IP). */
export const MAX_PER_IP = 10;
/** Higher than the IP limit, so it only matters when one account is tried from many addresses. */
export const MAX_PER_ACCOUNT = 20;
const SWEEP_AT = 10_000;

type Entry = { count: number; resetAt: number };

/**
 * Slows down password guessing. Only failed attempts count, so a salon whose people
 * share one address is never blocked for signing in normally. In memory: it resets on
 * restart and is per server process.
 */
@Injectable()
export class LoginLimiter {
  private readonly entries = new Map<string, Entry>();

  /** Counts an attempt up front (so parallel guesses count too); call the result to take it back. */
  begin(ip: string | undefined, username: string, now = Date.now()): () => void {
    if (this.entries.size > SWEEP_AT) {
      for (const [key, entry] of this.entries) if (entry.resetAt <= now) this.entries.delete(key);
    }
    const limits: Array<[string, number]> = [
      [`ip:${ip ?? 'unknown'}`, MAX_PER_IP],
      [`user:${username}`, MAX_PER_ACCOUNT],
    ];
    const current = limits.map(([key, max]) => {
      const found = this.entries.get(key);
      const entry = found && found.resetAt > now ? found : { count: 0, resetAt: now + WINDOW_MS };
      return { key, max, entry };
    });
    if (current.some(({ entry, max }) => entry.count >= max)) {
      throw new HttpException(
        { code: ErrorCodes.RATE_LIMITED, message: 'Too many attempts. Wait a minute and try again.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    for (const { key, entry } of current) {
      entry.count += 1;
      this.entries.set(key, entry);
    }
    return () => {
      for (const { entry } of current) entry.count -= 1;
    };
  }
}
