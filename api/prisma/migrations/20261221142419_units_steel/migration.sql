-- AlterTable
ALTER TABLE "Item" ADD COLUMN     "isSteel" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "kgPerMetre" DECIMAL(10,4),
ADD COLUMN     "standardLengthM" DECIMAL(10,3);

-- CreateTable
CREATE TABLE "ItemUnit" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "unit" TEXT NOT NULL,
    "factorToBase" DECIMAL(18,6) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ItemUnit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ItemUnit_companyId_idx" ON "ItemUnit"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "ItemUnit_itemId_unit_key" ON "ItemUnit"("itemId", "unit");

-- AddForeignKey
ALTER TABLE "ItemUnit" ADD CONSTRAINT "ItemUnit_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemUnit" ADD CONSTRAINT "ItemUnit_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A conversion factor is always positive.
ALTER TABLE "ItemUnit" ADD CONSTRAINT "ItemUnit_factorToBase_positive" CHECK ("factorToBase" > 0);
