import { describe, expect, it } from 'vitest';
import { admits, eligibleDays, progressOf, statusOf } from './progress.js';

const dates = { startDate: '2026-12-01', endDate: '2027-01-10', active: true };

describe('contests', () => {
  it('a manager takes part only in a product contest, staff in both', () => {
    expect([admits('product', 'manager'), admits('service', 'manager')]).toEqual([true, false]);
    expect([admits('product', 'staff'), admits('service', 'staff')]).toEqual([true, true]);
    for (const role of ['admin', 'cluster', 'hr'] as const) expect(admits('product', role)).toBe(false);
  });

  it('counts waiting and verified work, but only verified work reaches the target', () => {
    const entries = [{ qty: 2, status: 'verified' }, { qty: 1, status: 'pending' }, { qty: 9, status: 'rejected' }] as const;
    expect(progressOf(3, [...entries])).toEqual({ count: 3, verified: 2, pending: 1, reached: false });
    expect(progressOf(2, [...entries]).reached).toBe(true);
    expect(progressOf(3, [])).toEqual({ count: 0, verified: 0, pending: 0, reached: false });
  });

  it('work is for today or up to 14 days back, from its first day', () => {
    const days = eligibleDays(dates, '2026-12-20');
    expect([days[0], days.at(-1), days.length]).toEqual(['2026-12-20', '2026-12-06', 15]);
    expect(eligibleDays(dates, '2026-12-03')).toEqual(['2026-12-03', '2026-12-02', '2026-12-01']);
  });

  it('none unless it is live', () => {
    expect(statusOf(dates, '2026-11-30')).toBe('upcoming');
    expect(statusOf(dates, '2027-01-10')).toBe('live');
    expect(statusOf(dates, '2027-01-11')).toBe('finished');
    expect(statusOf({ ...dates, active: false }, '2026-12-16')).toBe('ended');
    for (const day of ['2026-11-30', '2027-01-11']) expect(eligibleDays(dates, day)).toEqual([]);
    expect(eligibleDays({ ...dates, active: false }, '2026-12-16')).toEqual([]);
  });
});
