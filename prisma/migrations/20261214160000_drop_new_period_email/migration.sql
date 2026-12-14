-- The new-period email had a switch but nothing ever sent it (the app has no scheduled jobs), so it goes.
ALTER TABLE "Shop" DROP COLUMN "newPeriodEmail";

DELETE FROM "EmailMessage" WHERE "kind" = 'NEW_PERIOD';
ALTER TYPE "EmailKind" RENAME TO "EmailKind_old";
CREATE TYPE "EmailKind" AS ENUM ('LOW_BALANCE', 'WELCOME');
ALTER TABLE "EmailMessage" ALTER COLUMN "kind" TYPE "EmailKind" USING ("kind"::text::"EmailKind");
DROP TYPE "EmailKind_old";
