// Turning instants into the shop's local calendar and back. Allowance periods start at local midnight
// in the shop's time zone, so "Q4" for a New York store ends at 05:00 UTC on 1 January.

import {
  formatLocalDate,
  parsePeriodKey,
  periodDates,
  periodKey,
  type LocalDate,
  type Period,
} from '../../shared/periods';

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 64) return false;
  try {
    formatterFor(timeZone);
    return true;
  } catch {
    return false;
  }
}

export function timeZoneNames(): string[] {
  return Intl.supportedValuesOf('timeZone');
}

/** The shop-local calendar date at an instant. */
export function localDateAt(instant: Date, timeZone: string): LocalDate {
  const parts = formatterFor(timeZone).formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return { year: read('year'), month: read('month'), day: read('day') };
}

function compare(a: LocalDate, b: LocalDate): number {
  return a.year - b.year || a.month - b.month || a.day - b.day;
}

/**
 * The first instant of a local calendar day. Usually local midnight; where a daylight-saving jump skips
 * midnight (Sao Paulo, 4 Nov 2018: 00:00 became 01:00) it is the first instant that exists on that day.
 * Found by binary search to the second, so no offset arithmetic can be off by an hour.
 */
export function startOfLocalDay(date: LocalDate, timeZone: string): Date {
  const wallClockAsUtc = Date.UTC(date.year, date.month - 1, date.day);
  // UTC offsets run from -12:00 to +14:00; search a window that covers both with a day to spare.
  let low = wallClockAsUtc - 40 * 3600_000;
  let high = wallClockAsUtc + 40 * 3600_000;
  while (high - low > 1000) {
    const middle = low + Math.floor((high - low) / 2000) * 1000;
    if (compare(localDateAt(new Date(middle), timeZone), date) >= 0) high = middle;
    else low = middle;
  }
  return new Date(high);
}

export interface PeriodWindow {
  key: string;
  period: Period;
  /** First local day of the period, "2026-10-01". */
  startDate: string;
  /** First local day of the next period. */
  nextStartDate: string;
  /** Inclusive start instant. */
  start: Date;
  /** Exclusive end instant: the start of the next period. */
  end: Date;
}

export function periodWindowAt(instant: Date, timeZone: string, period: Period, quarterStartMonth = 1): PeriodWindow {
  return periodWindowForDate(localDateAt(instant, timeZone), timeZone, period, quarterStartMonth);
}

export function periodWindowForDate(
  date: LocalDate,
  timeZone: string,
  period: Period,
  quarterStartMonth = 1,
): PeriodWindow {
  const { start, next } = periodDates(date, period, quarterStartMonth);
  return {
    key: periodKey(date, period, quarterStartMonth),
    period,
    startDate: formatLocalDate(start),
    nextStartDate: formatLocalDate(next),
    start: startOfLocalDay(start, timeZone),
    end: startOfLocalDay(next, timeZone),
  };
}

/** Window for a stored period key ("2026-Q4"). Null when the key does not belong to the period. */
export function periodWindowForKey(
  key: string,
  timeZone: string,
  period: Period,
  quarterStartMonth = 1,
): PeriodWindow | null {
  const date = parsePeriodKey(key, period);
  if (!date) return null;
  const window = periodWindowForDate(date, timeZone, period, quarterStartMonth);
  return window.key === key ? window : null;
}

/** Whole days from an instant until the window ends, counted in the shop's calendar ("resets in 17 days"). */
export function daysUntil(end: Date, timeZone: string, now = new Date()): number {
  const today = localDateAt(now, timeZone);
  const last = localDateAt(end, timeZone);
  const index = (date: LocalDate) => Date.UTC(date.year, date.month - 1, date.day) / 86_400_000;
  return Math.max(0, Math.round(index(last) - index(today)));
}
