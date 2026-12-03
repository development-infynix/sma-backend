import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, isDate, todayInKolkata } from './dates.js';

describe('dates', () => {
  it('uses the India date, which starts 5:30 hours before UTC', () => {
    expect(todayInKolkata(new Date('2026-12-02T18:29:00Z'))).toBe('2026-12-02');
    expect(todayInKolkata(new Date('2026-12-02T18:30:00Z'))).toBe('2026-12-03');
  });

  it('adds days across months and counts them', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysBetween('2026-11-28', '2026-12-03')).toBe(5);
  });

  it('accepts only real dates', () => {
    expect(isDate('2028-02-29')).toBe(true);
    for (const bad of ['2026-02-29', '2026-13-01', '2026-1-1', 'today', '2026-12-03T00:00']) expect(isDate(bad)).toBe(false);
  });
});
