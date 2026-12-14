-- When an allowance balance could not be written to Shopify; Sync now sends them all and clears it.
ALTER TABLE "Shop" ADD COLUMN "snapshotsFailedAt" TIMESTAMP(3);
