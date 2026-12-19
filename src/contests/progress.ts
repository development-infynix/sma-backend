import type { Role } from '../auth/actor.js';

export type Kind = 'product' | 'service';
export type ContestStatus = 'upcoming' | 'live' | 'on_hold' | 'finished' | 'ended';
export type EntryStatus = 'pending' | 'verified' | 'rejected';

/** `start`, `end`: YYYY-MM-DD HH:MM, India time. */
export type Dates = { start: string; end: string; active: boolean; onHold: boolean };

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

/** `now`: YYYY-MM-DD HH:MM, India time. It is live through its end minute, which a hold does not move. */
export function statusOf({ active, start, end, onHold }: Dates, now: string): ContestStatus {
  if (!active) return 'ended';
  if (now > end) return 'finished';
  if (onHold) return 'on_hold';
  return now < start ? 'upcoming' : 'live';
}

/** A person has at most one waiting or verified entry for each task. */
export function progressOf(total: number, entries: Array<{ status: EntryStatus }>): Progress {
  const having = (status: EntryStatus) => entries.filter((entry) => entry.status === status).length;
  const verified = having('verified');
  const pending = having('pending');
  return { total, count: verified + pending, verified, pending, reached: total > 0 && verified >= total };
}
