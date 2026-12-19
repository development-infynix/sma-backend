import type { Role } from '../auth/actor.js';

export type Kind = 'product' | 'service';
export type ContestStatus = 'upcoming' | 'live' | 'on_hold' | 'finished' | 'ended';
export type EntryStatus = 'pending' | 'verified' | 'rejected';

/** The whole contest of one person; null: still working on it. */
export type Submission = 'sent' | 'verified' | 'rejected' | null;

/** `start`, `end`: YYYY-MM-DD HH:MM, India time. */
export type Dates = { start: string; end: string; active: boolean; onHold: boolean };

/** How many of the tasks one person has done; worked out from their entries, never stored. */
export type Progress = {
  /** Tasks in the contest. */
  total: number;
  /** Done; a rejected one is not, until it is done again. */
  count: number;
  state: Submission;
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

/** A person has at most one entry that is not rejected for each task. */
export function progressOf(total: number, entries: Array<{ status: EntryStatus }>, state: Submission): Progress {
  return { total, count: entries.filter((entry) => entry.status !== 'rejected').length, state };
}
