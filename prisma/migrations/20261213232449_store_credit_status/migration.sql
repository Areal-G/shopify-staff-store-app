/*
  Warnings:

  - You are about to drop the column `storeCreditTransactionId` on the `LedgerEntry` table. All the data in the column will be lost.

*/
-- CreateEnum
CREATE TYPE "StoreCreditStatus" AS ENUM ('PENDING', 'ISSUED', 'FAILED', 'UNKNOWN');

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "customerUpdatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "LedgerEntry" DROP COLUMN "storeCreditTransactionId",
ADD COLUMN     "storeCreditAccountId" TEXT,
ADD COLUMN     "storeCreditStatus" "StoreCreditStatus";
