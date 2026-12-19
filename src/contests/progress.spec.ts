import { describe, expect, it } from 'vitest';
import { admits, progressOf, statusOf } from './progress.js';

const dates = { start: '2026-12-01 10:00', end: '2027-01-10 18:00', active: true, onHold: false };

describe('contests', () => {
  it('a manager takes part only in a product contest, staff in both', () => {
    expect([admits('product', 'manager'), admits('service', 'manager')]).toEqual([true, false]);
    expect([admits('product', 'staff'), admits('service', 'staff')]).toEqual([true, true]);
    for (const role of ['admin', 'cluster', 'hr'] as const) expect(admits('product', role)).toBe(false);
  });

  it('counts tasks waiting and verified, but only verified ones complete the contest', () => {
    const entries = [{ status: 'verified' }, { status: 'pending' }, { status: 'rejected' }] as const;
    expect(progressOf(2, [...entries])).toEqual({ total: 2, count: 2, verified: 1, pending: 1, reached: false });
    expect(progressOf(1, [...entries]).reached).toBe(true);
    expect(progressOf(2, [])).toEqual({ total: 2, count: 0, verified: 0, pending: 0, reached: false });
  });

  it('its status comes from its dates and times', () => {
    expect(statusOf(dates, '2026-12-01 09:59')).toBe('upcoming');
    expect(statusOf(dates, '2026-12-01 10:00')).toBe('live');
    expect(statusOf(dates, '2027-01-10 18:00')).toBe('live');
    expect(statusOf(dates, '2027-01-10 18:01')).toBe('finished');
    for (const now of ['2026-12-01 09:59', '2026-12-16 12:00']) expect(statusOf({ ...dates, onHold: true }, now)).toBe('on_hold');
    expect(statusOf({ ...dates, onHold: true }, '2027-01-10 18:01')).toBe('finished');
    expect(statusOf({ ...dates, active: false }, '2026-12-16 12:00')).toBe('ended');
  });
});
