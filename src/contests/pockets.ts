import type { Role } from '../auth/actor.js';
import { addDays } from '../common/dates.js';

export type Kind = 'product' | 'service';
export type Period = 'week' | 'contest';
export type ContestStatus = 'upcoming' | 'live' | 'finished' | 'ended';
export type EntryStatus = 'pending' | 'verified' | 'rejected';

export type Rules = { period: Period; targetQty: number; days: number[]; startDate: string; endDate: string; active: boolean };

/** One person's count towards the target in one period; worked out from their entries, never stored. */
export type Pocket = {
  /** The week's Monday, or `all`. */
  key: string;
  /** Pending and verified together; rejected ones count nowhere. */
  count: number;
  verified: number;
  pending: number;
  /** The last day sold. */
  last: string | null;
  achieved: boolean;
  /** Enough verified: the points are theirs. */
  confirmed: boolean;
};

/** Work may be sent in this many days late. */
export const LATE_DAYS = 14;

/** Product: the salon's manager and its staff. Service: staff only. */
export function admits(kind: Kind, role: Role): boolean {
  return role === 'staff' || (kind === 'product' && role === 'manager');
}

export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay();
}

export function mondayOf(date: string): string {
  return addDays(date, -((weekdayOf(date) + 6) % 7));
}

export function keyOf(period: Period, date: string): string {
  return period === 'week' ? mondayOf(date) : 'all';
}

export function statusOf({ active, startDate, endDate }: Pick<Rules, 'active' | 'startDate' | 'endDate'>, today: string): ContestStatus {
  if (!active) return 'ended';
  if (today < startDate) return 'upcoming';
  return today > endDate ? 'finished' : 'live';
}

/** The days work may be sent in for today, newest first; none unless the contest is live. */
export function eligibleDays(rules: Rules, today: string): string[] {
  if (statusOf(rules, today) !== 'live') return [];
  const days: string[] = [];
  for (let back = 0; back <= LATE_DAYS; back += 1) {
    const day = addDays(today, -back);
    if (day < rules.startDate) break;
    if (rules.days.includes(weekdayOf(day))) days.push(day);
  }
  return days;
}

/** One person's pockets, newest first. The current one is always there, so an empty bar can show. */
export function pocketsFor(rules: Rules, entries: Array<{ date: string; qty: number; status: EntryStatus }>, today: string): Pocket[] {
  const now = today < rules.startDate ? rules.startDate : today > rules.endDate ? rules.endDate : today;
  const empty = (key: string): Pocket => ({ key, count: 0, verified: 0, pending: 0, last: null, achieved: false, confirmed: false });
  const current = keyOf(rules.period, now);
  const pockets = new Map([[current, empty(current)]]);
  for (const { date, qty, status } of entries) {
    if (status === 'rejected') continue;
    const key = keyOf(rules.period, date);
    const pocket = pockets.get(key) ?? empty(key);
    pocket.count += qty;
    pocket[status] += qty;
    if (!pocket.last || date > pocket.last) pocket.last = date;
    pocket.achieved = pocket.count >= rules.targetQty;
    pocket.confirmed = pocket.verified >= rules.targetQty;
    pockets.set(key, pocket);
  }
  return [...pockets.values()].sort((a, b) => b.key.localeCompare(a.key));
}
