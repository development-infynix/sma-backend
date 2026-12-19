import { describe, expect, it } from 'vitest';
import { admits, eligibleDays, keyOf, pocketsFor, statusOf, type Rules } from './pockets.js';

// 2026-12-14 is a Monday.
const rules: Rules = { period: 'week', targetQty: 3, days: [0, 1, 2, 3, 4, 5, 6], startDate: '2026-12-01', endDate: '2027-01-10', active: true };
const sold = (date: string, qty: number, status: 'pending' | 'verified' | 'rejected' = 'verified') => ({ date, qty, status });

describe('who takes part', () => {
  it('a manager only in a product contest, staff in both', () => {
    expect([admits('product', 'manager'), admits('service', 'manager')]).toEqual([true, false]);
    expect([admits('product', 'staff'), admits('service', 'staff')]).toEqual([true, true]);
    for (const role of ['admin', 'cluster', 'hr'] as const) expect(admits('product', role)).toBe(false);
  });
});

describe('pockets', () => {
  it('weeks start on Monday, over the year end too', () => {
    expect(['2026-12-13', '2026-12-14', '2026-12-20'].map((day) => keyOf('week', day))).toEqual(['2026-12-07', '2026-12-14', '2026-12-14']);
    expect(keyOf('week', '2027-01-03')).toBe('2026-12-28');
    expect(keyOf('contest', '2026-12-14')).toBe('all');
  });

  it('counts each week on its own, without rejected ones', () => {
    const entries = [sold('2026-12-08', 3), sold('2026-12-14', 2), sold('2026-12-16', 1, 'pending'), sold('2026-12-16', 9, 'rejected')];
    expect(pocketsFor(rules, entries, '2026-12-16')).toEqual([
      { key: '2026-12-14', count: 3, verified: 2, pending: 1, last: '2026-12-16', achieved: true, confirmed: false },
      { key: '2026-12-07', count: 3, verified: 3, pending: 0, last: '2026-12-08', achieved: true, confirmed: true },
    ]);
  });

  it('always has the current one, and one for a whole contest', () => {
    expect(pocketsFor(rules, [], '2026-12-16')).toMatchObject([{ key: '2026-12-14', count: 0 }]);
    expect(pocketsFor(rules, [], '2027-02-01')).toMatchObject([{ key: '2027-01-04' }]); // over: its last week
    const whole = pocketsFor({ ...rules, period: 'contest' }, [sold('2026-12-08', 1), sold('2026-12-16', 2)], '2026-12-16');
    expect(whole).toMatchObject([{ key: 'all', count: 3, confirmed: true }]);
  });
});

describe('eligible days', () => {
  it('go back 14 days, never ahead, only on its weekdays and dates', () => {
    const days = eligibleDays(rules, '2026-12-20');
    expect([days[0], days.at(-1), days.length]).toEqual(['2026-12-20', '2026-12-06', 15]);
    expect(eligibleDays(rules, '2026-12-03')).toEqual(['2026-12-03', '2026-12-02', '2026-12-01']);
    expect(eligibleDays({ ...rules, days: [5, 6, 0] }, '2026-12-14')).toEqual([
      '2026-12-13', '2026-12-12', '2026-12-11', '2026-12-06', '2026-12-05', '2026-12-04',
    ]);
  });

  it('none unless it is live', () => {
    expect(statusOf(rules, '2026-11-30')).toBe('upcoming');
    expect(statusOf(rules, '2027-01-11')).toBe('finished');
    expect(statusOf({ ...rules, active: false }, '2026-12-16')).toBe('ended');
    for (const day of ['2026-11-30', '2027-01-11']) expect(eligibleDays(rules, day)).toEqual([]);
    expect(eligibleDays({ ...rules, active: false }, '2026-12-16')).toEqual([]);
  });
});
