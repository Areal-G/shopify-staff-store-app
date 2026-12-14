// Idempotency keys of the ledger entries an order writes. Each makes a redelivered webhook a no-op, and the
// key tells a cancellation (the whole order is off, it no longer counts as an order) from a refund of part
// of it (money back, the order still counts).

export const spendKey = (orderId: string) => `spend:${orderId}`;

/** Kept as "refund:" so cancellations recorded before partial refunds existed still read as cancellations. */
export const CANCEL_PREFIX = 'refund:';
export const cancelKey = (orderId: string) => `${CANCEL_PREFIX}${orderId}`;

export const refundKey = (orderId: string, refundId: string) => `partial-refund:${orderId}:${refundId}`;

export function isCancellation(entry: { kind: string; idempotencyKey: string }): boolean {
  return entry.kind === 'REFUND' && entry.idempotencyKey.startsWith(CANCEL_PREFIX);
}
