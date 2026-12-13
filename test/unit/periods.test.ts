import { describe, expect, it } from 'vitest';
import {
  parseLocalDate,
  parsePeriodKey,
  periodDates,
  periodKey,
  periodKeyForDate,
  periodLabel,
} from '../../shared/periods';
import {
  isValidTimeZone,
  localDateAt,
  periodWindowAt,
  periodWindowForKey,
  startOfLocalDay,
} from '../../app/lib/time-zones';

describe('local dates and period keys', () => {
  it('reads only real calendar dates', () => {
    expect(parseLocalDate('2026-12-31')).toEqual({ year: 2026, month: 12, day: 31 });
    expect(parseLocalDate('2028-02-29')).not.toBeNull();
    expect(parseLocalDate('2026-02-29')).toBeNull();
    expect(parseLocalDate('2100-02-29')).toBeNull();
    expect(parseLocalDate('2000-02-29')).not.toBeNull();
    expect(parseLocalDate('2026-13-01')).toBeNull();
    expect(parseLocalDate('2026-04-31')).toBeNull();
    expect(parseLocalDate('26-1-1')).toBeNull();
  });

  it('names months, quarters and years', () => {
    const date = { year: 2026, month: 11, day: 14 };
    expect(periodKey(date, 'MONTH')).toBe('2026-11');
    expect(periodKey(date, 'QUARTER')).toBe('2026-Q4');
    expect(periodKey(date, 'YEAR')).toBe('2026');
    expect(periodKeyForDate('2026-03-31', 'QUARTER')).toBe('2026-Q1');
    expect(periodKeyForDate('2026-04-01', 'QUARTER')).toBe('2026-Q2');
    expect(periodKeyForDate('not a date', 'MONTH')).toBeNull();
  });

  it('finds the first day of the period and of the next one', () => {
    expect(periodDates({ year: 2026, month: 12, day: 9 }, 'MONTH')).toEqual({
      start: { year: 2026, month: 12, day: 1 },
      next: { year: 2027, month: 1, day: 1 },
    });
    expect(periodDates({ year: 2026, month: 11, day: 9 }, 'QUARTER')).toEqual({
      start: { year: 2026, month: 10, day: 1 },
      next: { year: 2027, month: 1, day: 1 },
    });
    expect(periodDates({ year: 2026, month: 5, day: 9 }, 'QUARTER').next).toEqual({ year: 2026, month: 7, day: 1 });
  });

  it('reads keys back only for their own period', () => {
    expect(parsePeriodKey('2026-Q4', 'QUARTER')).toEqual({ year: 2026, month: 10, day: 1 });
    expect(parsePeriodKey('2026-07', 'MONTH')).toEqual({ year: 2026, month: 7, day: 1 });
    expect(parsePeriodKey('2026', 'YEAR')).toEqual({ year: 2026, month: 1, day: 1 });
    expect(parsePeriodKey('2026-Q4', 'MONTH')).toBeNull();
    expect(parsePeriodKey('2026-13', 'MONTH')).toBeNull();
    expect(periodLabel('2026-Q4', 'QUARTER')).toBe('Q4 2026');
    expect(periodLabel('2026-02', 'MONTH')).toBe('Feb 2026');
  });
});

describe('periods in the shop time zone', () => {
  it('puts a late New Year’s Eve order in the old quarter in New York', () => {
    const instant = new Date('2027-01-01T04:30:00Z'); // 23:30 on 31 Dec in New York
    expect(localDateAt(instant, 'America/New_York')).toEqual({ year: 2026, month: 12, day: 31 });
    expect(periodWindowAt(instant, 'America/New_York', 'QUARTER').key).toBe('2026-Q4');
    expect(periodWindowAt(instant, 'UTC', 'QUARTER').key).toBe('2027-Q1');
  });

  it('puts the same instant in the new year in Sydney', () => {
    const instant = new Date('2026-12-31T13:30:00Z'); // 00:30 on 1 Jan in Sydney (UTC+11)
    expect(periodWindowAt(instant, 'Australia/Sydney', 'YEAR').key).toBe('2027');
    expect(periodWindowAt(instant, 'America/Los_Angeles', 'YEAR').key).toBe('2026');
  });

  it('starts and ends a quarter at local midnight across a DST change', () => {
    const window = periodWindowAt(new Date('2026-11-20T12:00:00Z'), 'America/New_York', 'QUARTER');
    expect(window.startDate).toBe('2026-10-01');
    expect(window.nextStartDate).toBe('2027-01-01');
    expect(window.start.toISOString()).toBe('2026-10-01T04:00:00.000Z'); // EDT, UTC-4
    expect(window.end.toISOString()).toBe('2027-01-01T05:00:00.000Z'); // EST, UTC-5
  });

  it('handles half-hour and 45-minute offsets', () => {
    expect(startOfLocalDay({ year: 2027, month: 1, day: 1 }, 'Asia/Kolkata').toISOString()).toBe(
      '2026-12-31T18:30:00.000Z',
    );
    expect(startOfLocalDay({ year: 2027, month: 1, day: 1 }, 'Pacific/Chatham').toISOString()).toBe(
      '2026-12-31T10:15:00.000Z', // UTC+13:45 in summer
    );
  });

  it('starts the day at 01:00 when DST skips midnight', () => {
    // Sao Paulo moved its clocks from 00:00 to 01:00 on 4 November 2018 (UTC-3 to UTC-2).
    expect(startOfLocalDay({ year: 2018, month: 11, day: 4 }, 'America/Sao_Paulo').toISOString()).toBe(
      '2018-11-04T03:00:00.000Z',
    );
  });

  it('has no gap or overlap between consecutive months', () => {
    let instant = new Date('2026-01-15T12:00:00Z');
    for (let i = 0; i < 24; i++) {
      const window = periodWindowAt(instant, 'Europe/London', 'MONTH');
      const next = periodWindowAt(window.end, 'Europe/London', 'MONTH');
      expect(next.start.getTime()).toBe(window.end.getTime());
      expect(periodWindowAt(new Date(window.end.getTime() - 1000), 'Europe/London', 'MONTH').key).toBe(window.key);
      instant = window.end;
    }
  });

  it('rebuilds a window from its key', () => {
    const window = periodWindowForKey('2026-Q4', 'Europe/Berlin', 'QUARTER');
    expect(window?.start.toISOString()).toBe('2026-09-30T22:00:00.000Z');
    expect(periodWindowForKey('2026-Q4', 'Europe/Berlin', 'MONTH')).toBeNull();
    expect(periodWindowForKey('junk', 'UTC', 'YEAR')).toBeNull();
  });

  it('validates time zone names', () => {
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });
});
