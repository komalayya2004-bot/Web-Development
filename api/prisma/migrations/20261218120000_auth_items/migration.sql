-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('ADMIN', 'YARD_SUPERVISOR', 'PURCHASE', 'SHOWROOM_MANAGER', 'SHOWROOM_STAFF', 'VIEWER');

-- AlterTable: Item
-- Existing items get baseUnit 'NOS' so the column can be NOT NULL. Review
-- them after deploying if any exist.
ALTER TABLE "Item" ADD COLUMN     "active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "baseUnit" TEXT NOT NULL DEFAULT 'NOS',
ADD COLUMN     "brand" TEXT,
ADD COLUMN     "category" TEXT;
ALTER TABLE "Item" ALTER COLUMN "baseUnit" DROP DEFAULT;

-- AlterTable: User
-- Users created before login existed get a unique placeholder email, a
-- password hash that matches no password, and active = false, so they
-- cannot log in until an administrator sets them up.
ALTER TABLE "User" ADD COLUMN     "active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "email" TEXT,
ADD COLUMN     "passwordHash" TEXT,
ADD COLUMN     "role" "UserRole" NOT NULL DEFAULT 'VIEWER';
UPDATE "User"
SET "email" = 'pre-login-' || "id" || '@invalid.local',
    "passwordHash" = '!',
    "active" = false;
ALTER TABLE "User" ALTER COLUMN "email" SET NOT NULL,
ALTER COLUMN "passwordHash" SET NOT NULL;

-- CreateTable
CREATE TABLE "UserSite" (
    "userId" UUID NOT NULL,
    "siteId" UUID NOT NULL,

    CONSTRAINT "UserSite_pkey" PRIMARY KEY ("userId","siteId")
);

-- CreateIndex
CREATE INDEX "UserSite_siteId_idx" ON "UserSite"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- AddForeignKey
ALTER TABLE "UserSite" ADD CONSTRAINT "UserSite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserSite" ADD CONSTRAINT "UserSite_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;
