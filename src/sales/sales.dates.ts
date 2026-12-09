import { addDays, isDate, todayInKolkata } from '../common/dates.js';
import type { Role } from '../auth/actor.js';
import { invalid } from './sales.errors.js';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** `YYYY-MM` (or any day of the month) → the first day as `YYYY-MM-DD`; no value → this India month. */
export function monthStart(value?: string): string {
  if (!value) return `${todayInKolkata().slice(0, 7)}-01`;
  if (MONTH.test(value)) return `${value}-01`;
  if (isDate(value)) return `${value.slice(0, 7)}-01`;
  throw invalid('Choose a month as YYYY-MM.');
}

export function monthName(month: string): string {
  return NAMES[Number(month.slice(5, 7)) - 1]!;
}

/** The `day`-th of that month, as `YYYY-MM-DD`. */
export function monthDay(month: string, day: number): string {
  return `${month.slice(0, 8)}${String(day).padStart(2, '0')}`;
}

/** S17: a future month is open; this month is open until the end of the closing day; past months are closed. */
export function targetState(month: string, closeDay: number): { open: boolean; closesOn: string } {
  const today = todayInKolkata();
  const thisMonth = `${today.slice(0, 7)}-01`;
  const open = month > thisMonth || (month === thisMonth && Number(today.slice(8, 10)) <= closeDay);
  return { open, closesOn: monthDay(month, closeDay) };
}

/** The India calendar day a timestamp falls on. */
export function indiaDay(value: Date | string): string {
  return todayInKolkata(new Date(value));
}

/** S11: never a future date; others may pick today or the previous 7 days, admin any past date. */
export function checkPaymentDate(role: Role, paidOn: string): void {
  if (!isDate(paidOn)) throw invalid('Choose a date.');
  const today = todayInKolkata();
  if (paidOn > today) throw invalid('Choose a date that is not in the future.');
  if (role !== 'admin' && paidOn < addDays(today, -7)) {
    throw invalid('Choose today or a date in the last 7 days.');
  }
}
