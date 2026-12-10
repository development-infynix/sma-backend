import { describe, expect, it } from 'vitest';
import { leaveDays } from './leave-days.js';

describe('L9 leave days', () => {
  it('counts calendar days inclusive, and a half day as 0.5', () => {
    expect(leaveDays('2026-12-10', '2026-12-10', 'full')).toBe(1);
    expect(leaveDays('2026-12-10', '2026-12-10', 'first')).toBe(0.5);
    expect(leaveDays('2026-12-30', '2027-01-02', 'full')).toBe(4);
    expect(leaveDays('2027-02-27', '2027-03-01', 'full')).toBe(3);
  });
});
