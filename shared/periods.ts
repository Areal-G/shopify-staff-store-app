// Allowance periods are calendar months, quarters or years in the shop's own time zone.
// This file works on local calendar dates ("2026-12-31") only, so the checkout Function can use it with
// the shop's local date from its input; turning instants into local dates lives in app/lib/time-zones.ts.

export type Period = 'MONTH' | 'QUARTER' | 'YEAR';

export const PERIODS: readonly Period[] = ['MONTH', 'QUARTER', 'YEAR'];

const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface LocalDate {
  year: number;
  month: number; // 1-12
  day: number;
}

export function parseLocalDate(value: string): LocalDate | null {
  const match = LOCAL_DATE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

export function formatLocalDate({ year, month, day }: LocalDate): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** "2026-12" for a month, "2026-Q4" for a quarter, "2026" for a year. */
export function periodKey(date: LocalDate, period: Period): string {
  const year = String(date.year).padStart(4, '0');
  switch (period) {
    case 'MONTH':
      return `${year}-${String(date.month).padStart(2, '0')}`;
    case 'QUARTER':
      return `${year}-Q${String(Math.floor((date.month - 1) / 3) + 1)}`;
    case 'YEAR':
      return year;
  }
}

/** The period key for a local date string, or null when the string is not a real date. */
export function periodKeyForDate(value: string, period: Period): string | null {
  const date = parseLocalDate(value);
  return date ? periodKey(date, period) : null;
}

/** First local day of the period and first local day of the next one. */
export function periodDates(date: LocalDate, period: Period): { start: LocalDate; next: LocalDate } {
  const { year, month } = date;
  switch (period) {
    case 'MONTH':
      return {
        start: { year, month, day: 1 },
        next: month === 12 ? { year: year + 1, month: 1, day: 1 } : { year, month: month + 1, day: 1 },
      };
    case 'QUARTER': {
      const first = Math.floor((month - 1) / 3) * 3 + 1;
      return {
        start: { year, month: first, day: 1 },
        next: first === 10 ? { year: year + 1, month: 1, day: 1 } : { year, month: first + 3, day: 1 },
      };
    }
    case 'YEAR':
      return { start: { year, month: 1, day: 1 }, next: { year: year + 1, month: 1, day: 1 } };
  }
}

const PERIOD_KEY = /^(\d{4})(?:-(\d{2})|-Q([1-4]))?$/;

/** Reads a period key back. Returns null for keys that do not match the period. */
export function parsePeriodKey(key: string, period: Period): LocalDate | null {
  const match = PERIOD_KEY.exec(key);
  if (!match) return null;
  const year = Number(match[1]);
  if (period === 'MONTH' && match[2]) {
    const month = Number(match[2]);
    return month >= 1 && month <= 12 ? { year, month, day: 1 } : null;
  }
  if (period === 'QUARTER' && match[3]) return { year, month: (Number(match[3]) - 1) * 3 + 1, day: 1 };
  if (period === 'YEAR' && !match[2] && !match[3]) return { year, month: 1, day: 1 };
  return null;
}

export function periodLabel(key: string, period: Period): string {
  const date = parsePeriodKey(key, period);
  if (!date) return key;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  switch (period) {
    case 'MONTH':
      return `${months[date.month - 1] ?? ''} ${String(date.year)}`;
    case 'QUARTER':
      return `Q${String(Math.floor((date.month - 1) / 3) + 1)} ${String(date.year)}`;
    case 'YEAR':
      return String(date.year);
  }
}

/** The label for a stored period key whatever its period: "2026-Q4" -> "Q4 2026", "2026-12" -> "Dec 2026". */
export function periodKeyLabel(key: string): string {
  const period: Period = /-Q\d$/.test(key) ? 'QUARTER' : /-\d{2}$/.test(key) ? 'MONTH' : 'YEAR';
  return periodLabel(key, period);
}

export const PERIOD_NOUN: Record<Period, string> = { MONTH: 'monthly', QUARTER: 'quarterly', YEAR: 'yearly' };
