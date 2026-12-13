import { describe, expect, it } from 'vitest';
import { checkManualAmount, storeCreditToIssue, summarizeAllowance } from '../../app/lib/allowance';

describe('summarizeAllowance', () => {
  it('starts every period with the full allowance', () => {
    const summary = summarizeAllowance(50000, []);
    expect(summary.remainingCents).toBe(50000);
    expect(summary.spentCents).toBe(0);
    expect(summary.overspent).toBe(false);
  });

  it('adds top-ups, refunds and adjustments and takes off spend', () => {
    const summary = summarizeAllowance(50000, [
      { kind: 'SPEND', amountCents: -12999 },
      { kind: 'SPEND', amountCents: -4500 },
      { kind: 'TOP_UP', amountCents: 10000 },
      { kind: 'REFUND', amountCents: 4500 },
      { kind: 'ADJUSTMENT', amountCents: -1 },
    ]);
    expect(summary.spentCents).toBe(17499);
    expect(summary.topUpsCents).toBe(10000);
    expect(summary.refundsCents).toBe(4500);
    expect(summary.adjustmentsCents).toBe(-1);
    expect(summary.remainingCents).toBe(50000 - 17499 + 10000 + 4500 - 1);
  });

  it('does not count issued store credit as extra allowance', () => {
    const summary = summarizeAllowance(50000, [{ kind: 'CREDIT_ISSUED', amountCents: 50000 }]);
    expect(summary.remainingCents).toBe(50000);
    expect(summary.creditIssuedCents).toBe(50000);
  });

  it('leaves out top-ups and credit whose store credit call failed, but keeps unknown ones', () => {
    const summary = summarizeAllowance(50000, [
      { kind: 'TOP_UP', amountCents: 10000, storeCreditStatus: 'FAILED' },
      { kind: 'TOP_UP', amountCents: 2000, storeCreditStatus: 'UNKNOWN' },
      { kind: 'CREDIT_ISSUED', amountCents: 50000, storeCreditStatus: 'FAILED' },
      { kind: 'CREDIT_ISSUED', amountCents: 50000, storeCreditStatus: 'ISSUED' },
    ]);
    expect(summary.topUpsCents).toBe(2000);
    expect(summary.creditIssuedCents).toBe(50000);
    expect(summary.remainingCents).toBe(52000);
  });

  it('flags a period that went over, for example after the cap was lowered', () => {
    const summary = summarizeAllowance(10000, [{ kind: 'SPEND', amountCents: -25000 }]);
    expect(summary.remainingCents).toBe(-15000);
    expect(summary.overspent).toBe(true);
  });

  it('has no remaining amount when the group has no cap', () => {
    const summary = summarizeAllowance(null, [{ kind: 'SPEND', amountCents: -25000 }]);
    expect(summary.remainingCents).toBeNull();
    expect(summary.overspent).toBe(false);
    expect(summary.spentCents).toBe(25000);
  });

  it('sums a thousand one-cent orders exactly', () => {
    const entries = Array.from({ length: 1000 }, () => ({ kind: 'SPEND' as const, amountCents: -1 }));
    expect(summarizeAllowance(1000, entries).remainingCents).toBe(0);
  });

  it('refuses fractional amounts', () => {
    expect(() => summarizeAllowance(100.5, [])).toThrow(RangeError);
    expect(() => summarizeAllowance(100, [{ kind: 'SPEND', amountCents: -0.1 }])).toThrow(RangeError);
  });
});

describe('storeCreditToIssue', () => {
  it('issues the whole allowance once', () => {
    expect(storeCreditToIssue(summarizeAllowance(50000, []))).toBe(50000);
    expect(storeCreditToIssue(summarizeAllowance(50000, [{ kind: 'CREDIT_ISSUED', amountCents: 50000 }]))).toBe(0);
  });

  it('issues only the difference after a raise, and nothing after a cut', () => {
    expect(storeCreditToIssue(summarizeAllowance(60000, [{ kind: 'CREDIT_ISSUED', amountCents: 50000 }]))).toBe(10000);
    expect(storeCreditToIssue(summarizeAllowance(40000, [{ kind: 'CREDIT_ISSUED', amountCents: 50000 }]))).toBe(0);
    expect(storeCreditToIssue(summarizeAllowance(null, []))).toBe(0);
  });
});

describe('checkManualAmount', () => {
  it('accepts positive top-ups and non-zero adjustments', () => {
    expect(checkManualAmount(2500, 'TOP_UP')).toEqual({ ok: true, cents: 2500 });
    expect(checkManualAmount(-2500, 'ADJUSTMENT')).toEqual({ ok: true, cents: -2500 });
  });

  it('explains what is wrong', () => {
    expect(checkManualAmount(null, 'TOP_UP')).toMatchObject({ ok: false });
    expect(checkManualAmount(0, 'TOP_UP')).toEqual({ ok: false, message: 'A top-up must be more than zero' });
    expect(checkManualAmount(-5, 'TOP_UP')).toMatchObject({ ok: false });
    expect(checkManualAmount(0, 'ADJUSTMENT')).toEqual({ ok: false, message: 'An adjustment cannot be zero' });
    expect(checkManualAmount(2_000_000_000, 'TOP_UP')).toMatchObject({ ok: false });
  });
});
