-- Free orders and orders in another currency count as orders (for the orders-per-period limit) with nothing
-- taken from the allowance, so a spend, and the refund that cancels it, can be zero.
ALTER TABLE "LedgerEntry" DROP CONSTRAINT "LedgerEntry_amount_sign";
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_amount_sign" CHECK (
  ("kind" = 'SPEND' AND "amountCents" <= 0)
  OR ("kind" = 'REFUND' AND "amountCents" >= 0)
  OR ("kind" IN ('TOP_UP', 'CREDIT_ISSUED') AND "amountCents" > 0)
  OR ("kind" = 'ADJUSTMENT' AND "amountCents" <> 0)
);
