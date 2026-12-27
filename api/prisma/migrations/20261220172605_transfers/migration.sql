-- CreateEnum
CREATE TYPE "TransferStatus" AS ENUM ('DRAFT', 'DISPATCHED', 'RECEIVED');

-- CreateEnum
CREATE TYPE "TransferDiscrepancyStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateTable
CREATE TABLE "Transfer" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "sourceSiteId" UUID NOT NULL,
    "destinationSiteId" UUID NOT NULL,
    "status" "TransferStatus" NOT NULL DEFAULT 'DRAFT',
    "transferNumber" TEXT NOT NULL,
    "truckNumber" TEXT,
    "driverName" TEXT,
    "weighbridgeSlip" TEXT,
    "notes" TEXT,
    "createdById" UUID NOT NULL,
    "dispatchedById" UUID,
    "receivedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatchedAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3),

    CONSTRAINT "Transfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransferLine" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "transferId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "grade" "StockGrade" NOT NULL DEFAULT 'GOOD',
    "dispatchedQuantity" DECIMAL(18,3) NOT NULL,
    "receivedQuantity" DECIMAL(18,3),
    "enteredQuantity" DECIMAL(18,3) NOT NULL,
    "enteredUnit" TEXT NOT NULL,
    "receivedEnteredQuantity" DECIMAL(18,3),
    "receivedEnteredUnit" TEXT,
    "dispatchedPieces" INTEGER,
    "receivedPieces" INTEGER,
    "dispatchedWeightKg" DECIMAL(18,3),
    "receivedWeightKg" DECIMAL(18,3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TransferLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransferDiscrepancy" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "transferLineId" UUID NOT NULL,
    "status" "TransferDiscrepancyStatus" NOT NULL DEFAULT 'OPEN',
    "quantityDifference" DECIMAL(18,3) NOT NULL,
    "piecesDifference" INTEGER,
    "weightDifferenceKg" DECIMAL(18,3),
    "reason" TEXT NOT NULL,
    "supervisorNote" TEXT,
    "raisedById" UUID NOT NULL,
    "raisedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedById" UUID,
    "closedAt" TIMESTAMP(3),
    "closureReason" TEXT,
    "lossMovementId" UUID,

    CONSTRAINT "TransferDiscrepancy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Transfer_companyId_status_idx" ON "Transfer"("companyId", "status");

-- CreateIndex
CREATE INDEX "Transfer_companyId_sourceSiteId_idx" ON "Transfer"("companyId", "sourceSiteId");

-- CreateIndex
CREATE INDEX "Transfer_companyId_destinationSiteId_idx" ON "Transfer"("companyId", "destinationSiteId");

-- CreateIndex
CREATE UNIQUE INDEX "Transfer_companyId_transferNumber_key" ON "Transfer"("companyId", "transferNumber");

-- CreateIndex
CREATE INDEX "TransferLine_companyId_transferId_idx" ON "TransferLine"("companyId", "transferId");

-- CreateIndex
CREATE INDEX "TransferLine_companyId_itemId_idx" ON "TransferLine"("companyId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "TransferLine_transferId_itemId_grade_key" ON "TransferLine"("transferId", "itemId", "grade");

-- CreateIndex
CREATE UNIQUE INDEX "TransferDiscrepancy_transferLineId_key" ON "TransferDiscrepancy"("transferLineId");

-- CreateIndex
CREATE UNIQUE INDEX "TransferDiscrepancy_lossMovementId_key" ON "TransferDiscrepancy"("lossMovementId");

-- CreateIndex
CREATE INDEX "TransferDiscrepancy_companyId_status_idx" ON "TransferDiscrepancy"("companyId", "status");

-- AddForeignKey
ALTER TABLE "Movement" ADD CONSTRAINT "Movement_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "Transfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_sourceSiteId_fkey" FOREIGN KEY ("sourceSiteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_destinationSiteId_fkey" FOREIGN KEY ("destinationSiteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_dispatchedById_fkey" FOREIGN KEY ("dispatchedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferLine" ADD CONSTRAINT "TransferLine_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferLine" ADD CONSTRAINT "TransferLine_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "Transfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferLine" ADD CONSTRAINT "TransferLine_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferDiscrepancy" ADD CONSTRAINT "TransferDiscrepancy_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferDiscrepancy" ADD CONSTRAINT "TransferDiscrepancy_transferLineId_fkey" FOREIGN KEY ("transferLineId") REFERENCES "TransferLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferDiscrepancy" ADD CONSTRAINT "TransferDiscrepancy_raisedById_fkey" FOREIGN KEY ("raisedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferDiscrepancy" ADD CONSTRAINT "TransferDiscrepancy_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferDiscrepancy" ADD CONSTRAINT "TransferDiscrepancy_lossMovementId_fkey" FOREIGN KEY ("lossMovementId") REFERENCES "Movement"("id") ON DELETE SET NULL ON UPDATE CASCADE;
