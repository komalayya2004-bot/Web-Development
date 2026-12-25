-- CreateEnum
CREATE TYPE "AdjustmentReason" AS ENUM ('BREAKAGE', 'WASTAGE_IN_CUTTING', 'MISCOUNT', 'FOUND', 'SAMPLE', 'THEFT_SUSPECTED', 'OTHER');

-- CreateEnum
CREATE TYPE "OffcutStatus" AS ENUM ('AVAILABLE', 'USED', 'SCRAPPED');

-- AlterTable
ALTER TABLE "Movement" ADD COLUMN     "reasonCode" "AdjustmentReason",
ADD COLUMN     "unitCost" DECIMAL(18,4);

-- CreateTable
CREATE TABLE "Offcut" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "lengthM" DECIMAL(10,3) NOT NULL,
    "weightKg" DECIMAL(18,3) NOT NULL,
    "status" "OffcutStatus" NOT NULL,
    "createdByMovementId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Offcut_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Offcut_companyId_itemId_siteId_status_lengthM_idx" ON "Offcut"("companyId", "itemId", "siteId", "status", "lengthM");

-- AddForeignKey
ALTER TABLE "Offcut" ADD CONSTRAINT "Offcut_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Offcut" ADD CONSTRAINT "Offcut_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Offcut" ADD CONSTRAINT "Offcut_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Offcut" ADD CONSTRAINT "Offcut_createdByMovementId_fkey" FOREIGN KEY ("createdByMovementId") REFERENCES "Movement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Offcuts have a positive length and a non-negative weight; unit costs are never negative.
ALTER TABLE "Offcut" ADD CONSTRAINT "Offcut_lengthM_positive" CHECK ("lengthM" > 0);
ALTER TABLE "Offcut" ADD CONSTRAINT "Offcut_weightKg_nonnegative" CHECK ("weightKg" >= 0);
ALTER TABLE "Movement" ADD CONSTRAINT "Movement_unitCost_nonnegative" CHECK ("unitCost" IS NULL OR "unitCost" >= 0);
