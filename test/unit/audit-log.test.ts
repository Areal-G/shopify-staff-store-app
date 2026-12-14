import { describe, expect, it } from 'vitest';
import { eventKind, eventLook } from '../../app/lib/audit-events';
import { auditFilters, readAuditQuery } from '../../app/lib/audit-query';
import { csvDownload, toCsv } from '../../app/lib/export';
import { dayHeading } from '../../app/lib/format';
import { oneOf } from '../../app/lib/params';

const NOW = new Date('2026-12-14T17:00:00Z');
const NEW_YORK = 'America/New_York';

describe('audit log filters in the address', () => {
  it('reads known tabs and ranges and falls back for anything else', () => {
    expect(readAuditQuery(new URLSearchParams('tab=balances&who=admin:demo&range=90'))).toEqual({
      tab: 'balances',
      who: 'admin:demo',
      range: '90',
    });
    expect(readAuditQuery(new URLSearchParams('tab=secret&range=9999'))).toEqual({ tab: 'all', who: '', range: '30' });
  });

  it('turns the query into service filters', () => {
    expect(auditFilters({ tab: 'all', who: '', range: 'all' })).toEqual({
      category: null,
      actor: null,
      sinceDays: null,
    });
    expect(auditFilters({ tab: 'store', who: 'checkout', range: '7' })).toEqual({
      category: 'store',
      actor: 'checkout',
      sinceDays: 7,
    });
  });

  it('lets only listed options through', () => {
    expect(oneOf('b', ['a', 'b'] as const)).toBe('b');
    expect(oneOf('c', ['a', 'b'] as const)).toBeNull();
    expect(oneOf(null, ['a'] as const)).toBeNull();
  });
});

describe('how events look', () => {
  it('sorts actions into kinds', () => {
    expect(eventKind('group.store_credit_issued')).toBe('credit');
    expect(eventKind('employee.topped_up')).toBe('balance');
    expect(eventKind('employee.entry_undone')).toBe('balance');
    expect(eventKind('employees.imported')).toBe('import');
    expect(eventKind('employee.moved')).toBe('people');
    expect(eventKind('checkout.stopped')).toBe('stopped');
    expect(eventKind('order.cancelled')).toBe('order');
    expect(eventKind('email.queued')).toBe('email');
    expect(eventKind('group.updated')).toBe('setup');
  });

  it('gives every kind an icon and a tone', () => {
    expect(eventLook('stopped')).toEqual({ icon: 'x', tone: 'bad' });
    expect(eventLook('credit')).toEqual({ icon: 'gift', tone: 'credit' });
  });

  it('heads each day in the shop time zone', () => {
    expect(dayHeading(new Date('2026-12-14T14:00:00Z'), NEW_YORK, NOW)).toBe('Today · Dec 14');
    expect(dayHeading(new Date('2026-12-14T03:00:00Z'), NEW_YORK, NOW)).toBe('Yesterday · Dec 13');
    expect(dayHeading(new Date('2026-12-12T15:00:00Z'), NEW_YORK, NOW)).toBe('Dec 12');
  });
});

describe('CSV downloads', () => {
  it('is saved under a safe file name', async () => {
    const response = csvDownload(toCsv(['a'], [['=1+1']]), 'audit "log".csv');
    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="audit__log_.csv"');
    expect(await response.text()).toBe("a\r\n'=1+1\r\n");
  });
});
