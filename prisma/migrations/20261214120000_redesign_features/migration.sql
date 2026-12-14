-- CreateEnum
CREATE TYPE "EnforcementMode" AS ENUM ('BLOCK', 'WARN', 'OFF');

-- CreateEnum
CREATE TYPE "AccessMode" AS ENUM ('BLOCK', 'HIDE');

-- CreateEnum
CREATE TYPE "EmailKind" AS ENUM ('LOW_BALANCE', 'NEW_PERIOD', 'WELCOME');

-- CreateEnum
CREATE TYPE "EmailStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED');

-- AlterEnum
ALTER TYPE "AllowancePeriod" ADD VALUE 'NEVER';

-- AlterTable
ALTER TABLE "Shop" ADD COLUMN     "name" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "accountBlockEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "checkoutMessages" JSONB,
ADD COLUMN     "countRefunds" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "enforcementMode" "EnforcementMode" NOT NULL DEFAULT 'OFF',
ADD COLUMN     "lowBalanceEmail" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "newPeriodEmail" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "previewTriedAt" TIMESTAMP(3),
ADD COLUMN     "quarterStartMonth" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "setupDismissedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Group" ADD COLUMN     "enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "maxOrdersPerPeriod" INTEGER;

-- AlterTable
ALTER TABLE "AccessRule" ADD COLUMN     "anyGroup" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "maxPerOrder" INTEGER,
ADD COLUMN     "mode" "AccessMode" NOT NULL DEFAULT 'BLOCK',
ADD COLUMN     "pausedAt" TIMESTAMP(3),
ADD COLUMN     "pausedBy" TEXT;

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "joinedGroupAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "LedgerEntry" ADD COLUMN     "itemCount" INTEGER,
ADD COLUMN     "reversesId" TEXT;

-- CreateTable
CREATE TABLE "ImportBatch" (
    "id" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "changes" JSONB NOT NULL,
    "emailNewPeople" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),
    "undoneBy" TEXT,

    CONSTRAINT "ImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailMessage" (
    "id" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "employeeId" TEXT,
    "to" TEXT NOT NULL,
    "kind" "EmailKind" NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "EmailStatus" NOT NULL DEFAULT 'QUEUED',
    "error" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "EmailMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ImportBatch_shopDomain_createdAt_idx" ON "ImportBatch"("shopDomain", "createdAt");

-- CreateIndex
CREATE INDEX "EmailMessage_shopDomain_createdAt_idx" ON "EmailMessage"("shopDomain", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailMessage_shopDomain_dedupeKey_key" ON "EmailMessage"("shopDomain", "dedupeKey");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerEntry_reversesId_key" ON "LedgerEntry"("reversesId");

-- AddForeignKey
ALTER TABLE "ImportBatch" ADD CONSTRAINT "ImportBatch_shopDomain_fkey" FOREIGN KEY ("shopDomain") REFERENCES "Shop"("domain") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_shopDomain_fkey" FOREIGN KEY ("shopDomain") REFERENCES "Shop"("domain") ON DELETE CASCADE ON UPDATE CASCADE;


-- Existing stores keep what they had: checkout rules that were on now block, and a store that already has
-- groups does not see the first-run guide.
UPDATE "Shop" SET "enforcementMode" = 'BLOCK' WHERE "validationEnabled" = true;
UPDATE "Shop" SET "setupDismissedAt" = CURRENT_TIMESTAMP
  WHERE EXISTS (SELECT 1 FROM "Group" WHERE "Group"."shopDomain" = "Shop"."domain");
UPDATE "Employee" SET "joinedGroupAt" = "createdAt" WHERE "groupId" IS NOT NULL;
