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

export interface SummaryOptions {
  /** False when the store chose not to give cancelled orders back to the allowance. */
  countRefunds?: boolean;
}

export function summarizeAllowance(
  allowanceCents: number | null,
  entries: readonly LedgerAmount[],
  options: SummaryOptions = {},
): AllowanceSummary {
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
        if (options.countRefunds !== false) refundsCents += entry.amountCents;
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

/**
 * Under this share of the allowance left, the balance is low: the Low chip and tab, the overview count,
 * the low-balance email, and the bars in the admin and on the storefront all use this one line.
 */
export const LOW_SHARE = 0.1;

export type BalanceTone = 'ok' | 'low' | 'over' | 'none';

/**
 * How a balance bar looks: "Low" under LOW_SHARE left, "Over" past the total (only possible in Warn only
 * mode, or when the allowance was lowered mid-period).
 */
export function balanceTone(leftCents: number | null, totalCents: number | null): BalanceTone {
  if (leftCents === null || totalCents === null || totalCents <= 0) return 'none';
  if (leftCents < 0) return 'over';
  return leftCents < totalCents * LOW_SHARE ? 'low' : 'ok';
}

/** Allowance plus top-ups and adjustments: the "of $650" of "$177 left of $650". */
export function balanceTotal(summary: AllowanceSummary): number | null {
  if (summary.allowanceCents === null) return null;
  return summary.allowanceCents + summary.topUpsCents + summary.adjustmentsCents;
}

/** What orders used, net of cancelled orders. */
export function netSpent(summary: AllowanceSummary): number {
  return summary.spentCents - summary.refundsCents;
}

export function isLowBalance(summary: AllowanceSummary): boolean {
  const total = balanceTotal(summary);
  return summary.remainingCents !== null && total !== null && total > 0 && summary.remainingCents < total * LOW_SHARE;
}
