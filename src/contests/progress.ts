import type { Role } from '../auth/actor.js';

export type Kind = 'product' | 'service';
export type ContestStatus = 'upcoming' | 'live' | 'finished' | 'ended';
export type EntryStatus = 'pending' | 'verified' | 'rejected';

export type Dates = { startDate: string; endDate: string; active: boolean };

/** How many of the tasks one person has completed; worked out from their entries, never stored. */
export type Progress = {
  /** Tasks in the contest. */
  total: number;
  /** Waiting and verified together; a rejected one counts nowhere. */
  count: number;
  verified: number;
  pending: number;
  /** Every task verified: the points are theirs. */
  reached: boolean;
};

/** Product: the salon's manager and its staff. Service: staff only. */
export function admits(kind: Kind, role: Role): boolean {
  return role === 'staff' || (kind === 'product' && role === 'manager');
}

export function statusOf({ active, startDate, endDate }: Dates, today: string): ContestStatus {
  if (!active) return 'ended';
  if (today < startDate) return 'upcoming';
  return today > endDate ? 'finished' : 'live';
}

/** A person has at most one waiting or verified entry for each task. */
export function progressOf(total: number, entries: Array<{ status: EntryStatus }>): Progress {
  const having = (status: EntryStatus) => entries.filter((entry) => entry.status === status).length;
  const verified = having('verified');
  const pending = having('pending');
  return { total, count: verified + pending, verified, pending, reached: total > 0 && verified >= total };
}
