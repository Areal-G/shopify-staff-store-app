// Allowance periods are calendar months, quarters or years in the shop's own time zone, or one period that
// never ends. Quarters can start in any month, for stores whose financial year does not start in January.
// This file works on local calendar dates ("2026-12-31") only, so the checkout Function can use it with
// the shop's local date from its input; turning instants into local dates lives in app/lib/time-zones.ts.

export type Period = 'MONTH' | 'QUARTER' | 'YEAR' | 'NEVER';

export const PERIODS: readonly Period[] = ['MONTH', 'QUARTER', 'YEAR', 'NEVER'];

/** The one period key of an allowance that never resets. */
export const NEVER_KEY = 'all';

const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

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

/** A month number from 1 to 12, or 1 for anything else. */
export function quarterStartOrDefault(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 12 ? value : 1;
}

function addMonths(date: LocalDate, months: number): LocalDate {
  const index = date.year * 12 + (date.month - 1) + months;
  return { year: Math.floor(index / 12), month: (index % 12) + 1, day: 1 };
}

/** First day of the quarter holding the date, for quarters that start in `startMonth`. */
function quarterStartDate(date: LocalDate, startMonth: number): LocalDate {
  const offset = (date.month - startMonth + 12) % 12;
  return addMonths({ year: date.year, month: date.month, day: 1 }, -(offset % 3));
}

/**
 * "2026-12" for a month, "2026-Q4" for a calendar quarter, "2026-11-Q" for a quarter starting in November,
 * "2026" for a year and "all" for an allowance that never resets.
 */
export function periodKey(date: LocalDate, period: Period, quarterStartMonth = 1): string {
  const year = String(date.year).padStart(4, '0');
  switch (period) {
    case 'MONTH':
      return `${year}-${String(date.month).padStart(2, '0')}`;
    case 'QUARTER': {
      const start = quarterStartDate(date, quarterStartOrDefault(quarterStartMonth));
      if (quarterStartOrDefault(quarterStartMonth) === 1) {
        return `${year}-Q${String(Math.floor((date.month - 1) / 3) + 1)}`;
      }
      return `${String(start.year).padStart(4, '0')}-${String(start.month).padStart(2, '0')}-Q`;
    }
    case 'YEAR':
      return year;
    case 'NEVER':
      return NEVER_KEY;
  }
}

/** The period key for a local date string, or null when the string is not a real date. */
export function periodKeyForDate(value: string, period: Period, quarterStartMonth = 1): string | null {
  const date = parseLocalDate(value);
  return date ? periodKey(date, period, quarterStartMonth) : null;
}

/** An allowance that never resets starts here and ends here (far enough to never be reached). */
const NEVER_START: LocalDate = { year: 2000, month: 1, day: 1 };
const NEVER_END: LocalDate = { year: 9999, month: 1, day: 1 };

/** First local day of the period and first local day of the next one. */
export function periodDates(
  date: LocalDate,
  period: Period,
  quarterStartMonth = 1,
): { start: LocalDate; next: LocalDate } {
  const { year, month } = date;
  switch (period) {
    case 'MONTH':
      return { start: { year, month, day: 1 }, next: addMonths({ year, month, day: 1 }, 1) };
    case 'QUARTER': {
      const start = quarterStartDate(date, quarterStartOrDefault(quarterStartMonth));
      return { start, next: addMonths(start, 3) };
    }
    case 'YEAR':
      return { start: { year, month: 1, day: 1 }, next: { year: year + 1, month: 1, day: 1 } };
    case 'NEVER':
      return { start: NEVER_START, next: NEVER_END };
  }
}

const PERIOD_KEY = /^(\d{4})(?:-(\d{2})(-Q)?|-Q([1-4]))?$/;

/** Reads a period key back to its first day. Returns null for keys that do not match the period. */
export function parsePeriodKey(key: string, period: Period): LocalDate | null {
  if (period === 'NEVER') return key === NEVER_KEY ? NEVER_START : null;
  const match = PERIOD_KEY.exec(key);
  if (!match) return null;
  const year = Number(match[1]);
  const month = match[2] ? Number(match[2]) : null;
  if (month !== null && (month < 1 || month > 12)) return null;
  if (period === 'MONTH' && month !== null && !match[3]) return { year, month, day: 1 };
  if (period === 'QUARTER' && month !== null && match[3]) return { year, month, day: 1 };
  if (period === 'QUARTER' && match[4]) return { year, month: (Number(match[4]) - 1) * 3 + 1, day: 1 };
  if (period === 'YEAR' && month === null && !match[4]) return { year, month: 1, day: 1 };
  return null;
}

export function periodLabel(key: string, period: Period): string {
  const date = parsePeriodKey(key, period);
  if (!date) return key;
  switch (period) {
    case 'MONTH':
      return `${MONTHS[date.month - 1] ?? ''} ${String(date.year)}`;
    case 'QUARTER': {
      if (/-Q\d$/.test(key)) return `Q${String(Math.floor((date.month - 1) / 3) + 1)} ${String(date.year)}`;
      const last = addMonths(date, 2);
      return `${MONTHS[date.month - 1] ?? ''} ${String(date.year)} to ${MONTHS[last.month - 1] ?? ''} ${String(last.year)}`;
    }
    case 'YEAR':
      return String(date.year);
    case 'NEVER':
      return 'All time';
  }
}

/** The period a stored key belongs to, whatever it is: "2026-Q4", "2026-11-Q", "2026-12", "2026" or "all". */
export function periodOfKey(key: string): Period {
  if (key === NEVER_KEY) return 'NEVER';
  if (/-Q\d?$/.test(key)) return 'QUARTER';
  if (/-\d{2}$/.test(key)) return 'MONTH';
  return 'YEAR';
}

/** The label for a stored period key whatever its period: "2026-Q4" -> "Q4 2026", "2026-12" -> "Dec 2026". */
export function periodKeyLabel(key: string): string {
  return periodLabel(key, periodOfKey(key));
}

/** For sentences: "your quarterly allowance". */
export const PERIOD_NOUN: Record<Period, string> = {
  MONTH: 'monthly',
  QUARTER: 'quarterly',
  YEAR: 'yearly',
  NEVER: 'staff',
};

/** For sentences: "$500 a quarter". */
export const PERIOD_UNIT: Record<Period, string> = {
  MONTH: 'a month',
  QUARTER: 'a quarter',
  YEAR: 'a year',
  NEVER: 'in total',
};
