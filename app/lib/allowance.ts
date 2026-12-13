// What an employee has left in a period, from the group's allowance and the period's ledger entries.
// Pure functions over integer minor units; the database code feeds them rows.

import { MAX_MINOR } from '../../shared/money';

export type LedgerKind = 'CREDIT_ISSUED' | 'TOP_UP' | 'SPEND' | 'REFUND' | 'ADJUSTMENT';

export type StoreCreditStatus = 'PENDING' | 'ISSUED' | 'FAILED' | 'UNKNOWN';

export interface LedgerAmount {
  kind: LedgerKind;
  amountCents: number;
  /** Entries whose store credit call failed did not happen and are left out. */
  storeCreditStatus?: StoreCreditStatus | null;
}

export interface AllowanceSummary {
  /** The group's allowance for the period; null when the group has no spend cap. */
  allowanceCents: number | null;
  topUpsCents: number;
  /** Positive: what orders used. */
  spentCents: number;
  refundsCents: number;
  adjustmentsCents: number;
  /** Store credit issued in Shopify for the allowance (not for top-ups, which carry their own credit). */
  creditIssuedCents: number;
  /** Null when there is no cap. Can be negative when orders went over (a cap lowered mid-period). */
  remainingCents: number | null;
  overspent: boolean;
}

function assertAmount(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${label} must be a whole number of minor units`);
}

export function summarizeAllowance(allowanceCents: number | null, entries: readonly LedgerAmount[]): AllowanceSummary {
  if (allowanceCents !== null) assertAmount(allowanceCents, 'allowance');
  let topUpsCents = 0;
  let spentCents = 0;
  let refundsCents = 0;
  let adjustmentsCents = 0;
  let creditIssuedCents = 0;

  for (const entry of entries) {
    assertAmount(entry.amountCents, entry.kind);
    if (entry.storeCreditStatus === 'FAILED') continue;
    switch (entry.kind) {
      case 'TOP_UP':
        topUpsCents += entry.amountCents;
        break;
      case 'SPEND':
        spentCents -= entry.amountCents;
        break;
      case 'REFUND':
        refundsCents += entry.amountCents;
        break;
      case 'ADJUSTMENT':
        adjustmentsCents += entry.amountCents;
        break;
      case 'CREDIT_ISSUED':
        creditIssuedCents += entry.amountCents;
        break;
    }
  }

  const remainingCents =
    allowanceCents === null ? null : allowanceCents + topUpsCents + refundsCents + adjustmentsCents - spentCents;

  return {
    allowanceCents,
    topUpsCents,
    spentCents,
    refundsCents,
    adjustmentsCents,
    creditIssuedCents,
    remainingCents,
    overspent: remainingCents !== null && remainingCents < 0,
  };
}

/**
 * How much of the period's allowance still has to be issued as store credit. Raising a group's allowance
 * mid-period issues only the difference; lowering it never takes credit back (do that with an adjustment).
 */
export function storeCreditToIssue(summary: AllowanceSummary): number {
  if (summary.allowanceCents === null) return 0;
  return Math.max(0, summary.allowanceCents - summary.creditIssuedCents);
}

export type AmountCheck = { ok: true; cents: number } | { ok: false; message: string };

/** Top-ups are positive; adjustments may be negative but never zero. */
export function checkManualAmount(cents: number | null, kind: 'TOP_UP' | 'ADJUSTMENT'): AmountCheck {
  if (cents === null || !Number.isSafeInteger(cents)) return { ok: false, message: 'Enter an amount like 25.00' };
  if (kind === 'TOP_UP' && cents <= 0) return { ok: false, message: 'A top-up must be more than zero' };
  if (cents === 0) return { ok: false, message: 'An adjustment cannot be zero' };
  if (Math.abs(cents) > MAX_MINOR) return { ok: false, message: 'That amount is larger than the app allows' };
  return { ok: true, cents };
}
