import { describe, expect, it } from 'vitest';
import { decimalToMinor, formatMinorPlain, MAX_MINOR, minorDigits, minorToDecimal } from '../../shared/money';

describe('decimalToMinor', () => {
  it('reads Shopify decimal strings without floating point', () => {
    expect(decimalToMinor('74.99', 'USD')).toBe(7499);
    // The float version: 74.99 * 100 === 7498.999999999999
    expect(Math.floor(74.99 * 100)).toBe(7498);
    expect(decimalToMinor('0.1', 'USD')).toBe(10);
    expect(decimalToMinor('1.005', 'USD')).toBe(101);
    expect(decimalToMinor('500', 'USD')).toBe(50000);
    expect(decimalToMinor('500.0', 'EUR')).toBe(50000);
    expect(decimalToMinor('007.50', 'USD')).toBe(750);
  });

  it('rounds extra decimals half away from zero', () => {
    expect(decimalToMinor('0.124', 'USD')).toBe(12);
    expect(decimalToMinor('0.125', 'USD')).toBe(13);
    expect(decimalToMinor('-0.125', 'USD')).toBe(-13);
    expect(decimalToMinor('0.0049', 'USD')).toBe(0);
  });

  it('uses the currency minor unit', () => {
    expect(minorDigits('JPY')).toBe(0);
    expect(minorDigits('kwd')).toBe(3);
    expect(minorDigits('USD')).toBe(2);
    expect(decimalToMinor('1500', 'JPY')).toBe(1500);
    expect(decimalToMinor('1500.6', 'JPY')).toBe(1501);
    expect(decimalToMinor('1.5', 'KWD')).toBe(1500);
  });

  it('refuses anything that is not a plain decimal', () => {
    for (const bad of ['', '1e3', '12,50', '$12', '1.2.3', ' . ', 'NaN', 'Infinity', '0x10', '--1']) {
      expect(decimalToMinor(bad, 'USD'), bad).toBeNull();
    }
  });

  it('refuses amounts above the app limit', () => {
    expect(decimalToMinor('10000000.00', 'USD')).toBe(MAX_MINOR);
    expect(decimalToMinor('10000000.01', 'USD')).toBeNull();
    expect(decimalToMinor('99999999999999999999', 'USD')).toBeNull();
  });

  it('never returns negative zero', () => {
    expect(Object.is(decimalToMinor('-0.00', 'USD'), 0)).toBe(true);
  });
});

describe('minorToDecimal', () => {
  it('writes minor units back as Shopify decimals', () => {
    expect(minorToDecimal(7499, 'USD')).toBe('74.99');
    expect(minorToDecimal(5, 'USD')).toBe('0.05');
    expect(minorToDecimal(-5, 'USD')).toBe('-0.05');
    expect(minorToDecimal(0, 'USD')).toBe('0.00');
    expect(minorToDecimal(1500, 'JPY')).toBe('1500');
    expect(minorToDecimal(1500, 'KWD')).toBe('1.500');
  });

  it('round-trips', () => {
    for (const cents of [0, 1, 99, 100, 12345, 50000, MAX_MINOR]) {
      expect(decimalToMinor(minorToDecimal(cents, 'USD'), 'USD')).toBe(cents);
    }
  });

  it('refuses fractions of a minor unit', () => {
    expect(() => minorToDecimal(1.5, 'USD')).toThrow(RangeError);
  });
});

describe('formatMinorPlain', () => {
  it('formats for checkout messages without Intl', () => {
    expect(formatMinorPlain(50000, 'USD')).toBe('$500.00');
    expect(formatMinorPlain(123456789, 'USD')).toBe('$1,234,567.89');
    expect(formatMinorPlain(-2500, 'EUR')).toBe('-€25.00');
    expect(formatMinorPlain(1500, 'JPY')).toBe('¥1,500');
    expect(formatMinorPlain(1500, 'CHF')).toBe('15.00 CHF');
  });
});
