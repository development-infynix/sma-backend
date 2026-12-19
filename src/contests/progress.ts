import type { Role } from '../auth/actor.js';
import { addDays } from '../common/dates.js';

export type Kind = 'product' | 'service';
export type ContestStatus = 'upcoming' | 'live' | 'finished' | 'ended';
export type EntryStatus = 'pending' | 'verified' | 'rejected';

export type Dates = { startDate: string; endDate: string; active: boolean };

/** One person's count towards the target; worked out from their entries, never stored. */
export type Progress = {
  /** Pending and verified together; rejected ones count nowhere. */
  count: number;
  verified: number;
  pending: number;
  /** Enough verified: the points are theirs. */
  reached: boolean;
};

/** Work may be sent in this many days late. */
export const LATE_DAYS = 14;

/** Product: the salon's manager and its staff. Service: staff only. */
export function admits(kind: Kind, role: Role): boolean {
  return role === 'staff' || (kind === 'product' && role === 'manager');
}

export function statusOf({ active, startDate, endDate }: Dates, today: string): ContestStatus {
  if (!active) return 'ended';
  if (today < startDate) return 'upcoming';
  return today > endDate ? 'finished' : 'live';
}

/** The days work may be sent in for today, newest first; none unless the contest is live. */
export function eligibleDays(dates: Dates, today: string): string[] {
  if (statusOf(dates, today) !== 'live') return [];
  return Array.from({ length: LATE_DAYS + 1 }, (_, back) => addDays(today, -back)).filter((day) => day >= dates.startDate);
}

export function progressOf(targetQty: number, entries: Array<{ qty: number; status: EntryStatus }>): Progress {
  const sum = (status: EntryStatus) => entries.reduce((total, entry) => (entry.status === status ? total + entry.qty : total), 0);
  const verified = sum('verified');
  const pending = sum('pending');
  return { count: verified + pending, verified, pending, reached: verified >= targetQty };
}
