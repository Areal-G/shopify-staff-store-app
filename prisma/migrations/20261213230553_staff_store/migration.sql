-- CreateEnum
CREATE TYPE "AllowancePeriod" AS ENUM ('MONTH', 'QUARTER', 'YEAR');

-- CreateEnum
CREATE TYPE "EmployeeStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'REDACTED');

-- CreateEnum
CREATE TYPE "LedgerKind" AS ENUM ('CREDIT_ISSUED', 'TOP_UP', 'SPEND', 'REFUND', 'ADJUSTMENT');

-- CreateTable
CREATE TABLE "Shop" (
    "domain" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "validationId" TEXT,
    "validationEnabled" BOOLEAN NOT NULL DEFAULT false,
    "configVersion" INTEGER NOT NULL DEFAULT 0,
    "configSyncedAt" TIMESTAMP(3),
    "installedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uninstalledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Shop_pkey" PRIMARY KEY ("domain")
);

-- CreateTable
CREATE TABLE "Group" (
    "id" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "customerTag" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "allowanceCents" INTEGER,
    "period" "AllowancePeriod" NOT NULL DEFAULT 'QUARTER',
    "issueStoreCredit" BOOLEAN NOT NULL DEFAULT false,
    "maxQuantityPerProduct" INTEGER,
    "maxOrderValueCents" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Group_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccessRule" (
    "id" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "collections" JSONB NOT NULL,
    "allowedTags" TEXT[],
    "message" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccessRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Employee" (
    "id" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "email" TEXT,
    "firstName" TEXT,
    "lastName" TEXT,
    "customerId" TEXT,
    "tags" TEXT[],
    "groupId" TEXT,
    "status" "EmployeeStatus" NOT NULL DEFAULT 'ACTIVE',
    "redactedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Employee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerEntry" (
    "id" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "kind" "LedgerKind" NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "orderId" TEXT,
    "orderName" TEXT,
    "storeCreditTransactionId" TEXT,
    "note" TEXT,
    "actor" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT,
    "summary" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DataRequest" (
    "id" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "customerId" TEXT,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DataRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Group_shopDomain_customerTag_key" ON "Group"("shopDomain", "customerTag");

-- CreateIndex
CREATE UNIQUE INDEX "Group_shopDomain_name_key" ON "Group"("shopDomain", "name");

-- CreateIndex
CREATE INDEX "AccessRule_shopDomain_idx" ON "AccessRule"("shopDomain");

-- CreateIndex
CREATE INDEX "Employee_shopDomain_groupId_idx" ON "Employee"("shopDomain", "groupId");

-- CreateIndex
CREATE UNIQUE INDEX "Employee_shopDomain_email_key" ON "Employee"("shopDomain", "email");

-- CreateIndex
CREATE UNIQUE INDEX "Employee_shopDomain_customerId_key" ON "Employee"("shopDomain", "customerId");

-- CreateIndex
CREATE INDEX "LedgerEntry_employeeId_periodKey_idx" ON "LedgerEntry"("employeeId", "periodKey");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerEntry_shopDomain_idempotencyKey_key" ON "LedgerEntry"("shopDomain", "idempotencyKey");

-- CreateIndex
CREATE INDEX "AuditEvent_shopDomain_createdAt_idx" ON "AuditEvent"("shopDomain", "createdAt");

-- CreateIndex
CREATE INDEX "WebhookDelivery_shopDomain_idx" ON "WebhookDelivery"("shopDomain");

-- CreateIndex
CREATE UNIQUE INDEX "DataRequest_shopDomain_requestId_key" ON "DataRequest"("shopDomain", "requestId");

-- AddForeignKey
ALTER TABLE "Group" ADD CONSTRAINT "Group_shopDomain_fkey" FOREIGN KEY ("shopDomain") REFERENCES "Shop"("domain") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessRule" ADD CONSTRAINT "AccessRule_shopDomain_fkey" FOREIGN KEY ("shopDomain") REFERENCES "Shop"("domain") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_shopDomain_fkey" FOREIGN KEY ("shopDomain") REFERENCES "Shop"("domain") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_shopDomain_fkey" FOREIGN KEY ("shopDomain") REFERENCES "Shop"("domain") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_shopDomain_fkey" FOREIGN KEY ("shopDomain") REFERENCES "Shop"("domain") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DataRequest" ADD CONSTRAINT "DataRequest_shopDomain_fkey" FOREIGN KEY ("shopDomain") REFERENCES "Shop"("domain") ON DELETE CASCADE ON UPDATE CASCADE;

-- Checks Prisma cannot express: the books stay straight whatever the code does.
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_amount_sign" CHECK (
  ("kind" = 'SPEND' AND "amountCents" < 0)
  OR ("kind" IN ('TOP_UP', 'REFUND', 'CREDIT_ISSUED') AND "amountCents" > 0)
  OR ("kind" = 'ADJUSTMENT' AND "amountCents" <> 0)
);
ALTER TABLE "Group" ADD CONSTRAINT "Group_limits_positive" CHECK (
  ("allowanceCents" IS NULL OR "allowanceCents" >= 0)
  AND ("maxQuantityPerProduct" IS NULL OR "maxQuantityPerProduct" > 0)
  AND ("maxOrderValueCents" IS NULL OR "maxOrderValueCents" > 0)
);
