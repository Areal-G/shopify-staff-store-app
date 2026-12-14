-- Refunds are found by their order: the overview's monthly spending and the refund webhooks.
CREATE INDEX "LedgerEntry_shopDomain_orderId_idx" ON "LedgerEntry"("shopDomain", "orderId");
