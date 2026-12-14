import { describe, expect, it } from 'vitest';
import { checkMessage, DEFAULT_MESSAGES, fillMessage, PLACEHOLDERS } from '../../shared/messages';
import { parsePeriodKey, periodDates, periodKey, periodLabel } from '../../shared/periods';
import { balanceTone, isLowBalance, summarizeAllowance } from '../../app/lib/allowance';
import { validateEmployeeCsv } from '../../app/lib/employee-csv';
import { crc32, toCsv, zipFiles } from '../../app/lib/export';
import { parseSettingsForm } from '../../app/lib/forms';
import { applyTemplate, EMPTY_GROUP, GROUP_TEMPLATES } from '../../app/lib/group-templates';
import { periodWindowAt } from '../../app/lib/time-zones';

const GROUPS = [{ id: 'g1', name: 'Staff', customerTag: 'staff' }];

describe('quarters that start in another month', () => {
  it('keys a quarter by its first month when quarters start in February', () => {
    expect(periodKey({ year: 2026, month: 12, day: 14 }, 'QUARTER', 2)).toBe('2026-11-Q');
    expect(periodKey({ year: 2027, month: 1, day: 31 }, 'QUARTER', 2)).toBe('2026-11-Q');
    expect(periodKey({ year: 2027, month: 2, day: 1 }, 'QUARTER', 2)).toBe('2027-02-Q');
    // January starts keep the familiar keys.
    expect(periodKey({ year: 2026, month: 12, day: 14 }, 'QUARTER', 1)).toBe('2026-Q4');
  });

  it('runs a February quarter from Nov 1 to Feb 1 and names it', () => {
    expect(periodDates({ year: 2026, month: 12, day: 14 }, 'QUARTER', 2)).toEqual({
      start: { year: 2026, month: 11, day: 1 },
      next: { year: 2027, month: 2, day: 1 },
    });
    expect(periodLabel('2026-11-Q', 'QUARTER')).toBe('Nov 2026 to Jan 2027');
    expect(parsePeriodKey('2026-11-Q', 'QUARTER')).toEqual({ year: 2026, month: 11, day: 1 });
  });

  it('uses the shop time zone for the window', () => {
    const window = periodWindowAt(new Date('2027-02-01T03:00:00Z'), 'America/New_York', 'QUARTER', 2);
    // Still Jan 31 in New York: the quarter that started in November.
    expect(window.key).toBe('2026-11-Q');
  });
});

describe('allowances that never reset', () => {
  it('keeps one period for all time', () => {
    expect(periodKey({ year: 2026, month: 12, day: 14 }, 'NEVER')).toBe('all');
    expect(periodKey({ year: 2031, month: 5, day: 2 }, 'NEVER')).toBe('all');
    expect(periodLabel('all', 'NEVER')).toBe('All time');
  });
});

describe('checkout messages', () => {
  it('fills every placeholder, as often as it appears', () => {
    expect(
      fillMessage('{group} orders can be up to {limit}. This one is {total}. {group}!', {
        group: 'Staff',
        limit: '$300.00',
        total: '$330.00',
      }),
    ).toBe('Staff orders can be up to $300.00. This one is $330.00. Staff!');
    expect(fillMessage(DEFAULT_MESSAGES.quantity, { product: 'Chef jacket', limit: '3', group: 'Staff' })).toBe(
      'Chef jacket: you can buy up to 3 with your Staff account.',
    );
  });

  it('refuses unknown words in braces, empty and overlong messages', () => {
    expect(checkMessage('Up to {limit}.', PLACEHOLDERS)).toBeNull();
    expect(checkMessage('Up to {limt}.', PLACEHOLDERS)).toMatch(/limt/);
    expect(checkMessage('   ', PLACEHOLDERS)).not.toBeNull();
    expect(checkMessage('x'.repeat(201), PLACEHOLDERS)).not.toBeNull();
  });

  it('reads edited messages from the settings form and rejects a bad one', () => {
    const form = new FormData();
    form.set('enforcementMode', 'WARN');
    form.set('quarterStartMonth', '2');
    form.set('message.orderCap', 'Orders up to {limit} please.');
    const parsed = parseSettingsForm(form);
    expect(parsed.ok && parsed.data).toMatchObject({
      enforcementMode: 'WARN',
      quarterStartMonth: 2,
      countRefunds: false,
      messages: { orderCap: 'Orders up to {limit} please.' },
    });
    form.set('message.orderCap', 'Orders up to {amount}');
    expect(parseSettingsForm(form).ok).toBe(false);
  });
});

describe('group templates', () => {
  it('fills the form from a template and clears what it leaves empty', () => {
    const values = applyTemplate('uniform');
    expect(values).toEqual({
      ...EMPTY_GROUP,
      name: 'Uniforms',
      customerTag: 'uniforms',
      period: 'YEAR',
      allowance: '300.00',
    });
    expect(applyTemplate('discount')).toMatchObject({
      allowance: '',
      maxQuantityPerProduct: '3',
      customerTag: 'staff',
    });
    expect(GROUP_TEMPLATES.map((template) => template.title)).toEqual([
      'Uniform allowance',
      'Staff discount store',
      'Trade customers',
    ]);
  });

  it('numbers the name and tag when a group already uses them', () => {
    expect(applyTemplate('discount', { names: ['Staff'], tags: ['staff'] })).toMatchObject({
      name: 'Staff 2',
      customerTag: 'staff-2',
    });
  });
});

describe('balances', () => {
  it('is low under 10% left, the same line everywhere, and over below zero', () => {
    expect(balanceTone(30000, 50000)).toBe('ok');
    // The same line as isLowBalance, the Low tab and the email: under 10% left.
    expect(balanceTone(12500, 50000)).toBe('ok');
    expect(balanceTone(5000, 50000)).toBe('ok');
    expect(balanceTone(4999, 50000)).toBe('low');
    expect(balanceTone(1200, 50000)).toBe('low');
    expect(balanceTone(-100, 50000)).toBe('over');
  });

  it('flags people with less than 10% left', () => {
    expect(
      isLowBalance(summarizeAllowance(50000, [{ kind: 'SPEND', amountCents: -48800, storeCreditStatus: null }])),
    ).toBe(true);
    expect(
      isLowBalance(summarizeAllowance(50000, [{ kind: 'SPEND', amountCents: -40000, storeCreditStatus: null }])),
    ).toBe(false);
    // Exactly 10% left is not low; one cent less is.
    expect(
      isLowBalance(summarizeAllowance(50000, [{ kind: 'SPEND', amountCents: -45000, storeCreditStatus: null }])),
    ).toBe(false);
    expect(
      isLowBalance(summarizeAllowance(50000, [{ kind: 'SPEND', amountCents: -45001, storeCreditStatus: null }])),
    ).toBe(true);
  });

  it('can leave cancelled orders out of the balance', () => {
    const entries = [
      { kind: 'SPEND' as const, amountCents: -9650, storeCreditStatus: null },
      { kind: 'REFUND' as const, amountCents: 9650, storeCreditStatus: null },
    ];
    expect(summarizeAllowance(50000, entries).remainingCents).toBe(50000);
    expect(summarizeAllowance(50000, entries, { countRefunds: false }).remainingCents).toBe(40350);
  });
});

describe('fixing an import in place', () => {
  it('lists every row with its problems, and takes typed fixes over the file', () => {
    const csv = 'email,first_name,group\nrosa.marin@fernhil,Rosa,Staff\ndaniel.cho@fernhill.example,Daniel,Staff\n';
    const first = validateEmployeeCsv(csv, GROUPS);
    expect(first.rows).toHaveLength(1);
    expect(first.lines.map((line) => [line.line, line.problems.length])).toEqual([
      [2, 1],
      [3, 0],
    ]);
    const fixed = validateEmployeeCsv(csv, GROUPS, new Map([[2, { email: 'rosa.marin@fernhill.example' }]]));
    expect(fixed.errors).toEqual([]);
    expect(fixed.rows.map((row) => row.email)).toEqual(['rosa.marin@fernhill.example', 'daniel.cho@fernhill.example']);
  });
});

describe('exports', () => {
  it('quotes CSV cells and defuses spreadsheet formulas', () => {
    expect(toCsv(['a', 'b'], [['x,y', '=SUM(A1)']])).toBe('a,b\r\n"x,y",\'=SUM(A1)\r\n');
  });

  it('leaves negative amounts as numbers a spreadsheet can add up', () => {
    expect(toCsv(['amount'], [['-12.34'], [-50], ['-7'], [-0.5]])).toBe('amount\r\n-12.34\r\n-50\r\n-7\r\n-0.5\r\n');
  });

  it('still defuses cells that start like a formula, including a minus that is not a plain number', () => {
    const cells = ['=HYPERLINK("x")', '+1', '@SUM(A1)', '\tx', '\rx', '-1+2', '-A1', '-', '--5'];
    expect(
      toCsv(
        ['a'],
        cells.map((value) => [value]),
      )
        .split('\r\n')
        .slice(1, -1),
    ).toEqual(['"\'=HYPERLINK(""x"")"', "'+1", "'@SUM(A1)", "'\tx", '"\'\rx"', "'-1+2", "'-A1", "'-", "'--5"]);
  });

  it('writes a ZIP that lists its files with the right checksums', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const zip = zipFiles([
      { name: 'a.csv', content: 'one' },
      { name: 'b.csv', content: 'two' },
    ]);
    const view = new DataView(zip.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    // End of central directory: two entries.
    expect(view.getUint32(zip.length - 22, true)).toBe(0x06054b50);
    expect(view.getUint16(zip.length - 12, true)).toBe(2);
  });
});
