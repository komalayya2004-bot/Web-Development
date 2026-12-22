-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('QUEUED', 'RUNNING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "ImportRowStatus" AS ENUM ('LOADED', 'CORRECTED', 'SKIPPED');

-- AlterTable
ALTER TABLE "Item" ADD COLUMN     "hsn" TEXT;

-- CreateTable
CREATE TABLE "ImportRun" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileHash" TEXT NOT NULL,
    "dryRun" BOOLEAN NOT NULL DEFAULT false,
    "status" "ImportStatus" NOT NULL DEFAULT 'QUEUED',
    "totalRows" INTEGER NOT NULL DEFAULT 0,
    "loaded" INTEGER NOT NULL DEFAULT 0,
    "corrected" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "itemsCreated" INTEGER NOT NULL DEFAULT 0,
    "itemsUpdated" INTEGER NOT NULL DEFAULT 0,
    "movementsPosted" INTEGER NOT NULL DEFAULT 0,
    "movementsExisting" INTEGER NOT NULL DEFAULT 0,
    "stockLinesNotLoaded" INTEGER NOT NULL DEFAULT 0,
    "messageCounts" JSONB NOT NULL DEFAULT '{}',
    "error" TEXT,
    "startedById" UUID NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ImportRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportRow" (
    "id" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "status" "ImportRowStatus" NOT NULL,
    "itemCode" TEXT,
    "itemName" TEXT,
    "messages" TEXT[],
    "messageCodes" TEXT[],

    CONSTRAINT "ImportRow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ImportRun_companyId_startedAt_idx" ON "ImportRun"("companyId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ImportRow_runId_rowNumber_key" ON "ImportRow"("runId", "rowNumber");

-- AddForeignKey
ALTER TABLE "ImportRun" ADD CONSTRAINT "ImportRun_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportRun" ADD CONSTRAINT "ImportRun_startedById_fkey" FOREIGN KEY ("startedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportRow" ADD CONSTRAINT "ImportRow_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ImportRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- At most one QUEUED or RUNNING import per company, enforced atomically.
CREATE UNIQUE INDEX "ImportRun_one_active_per_company" ON "ImportRun"("companyId") WHERE "status" IN ('QUEUED', 'RUNNING');

-- An imported opening line is posted once: reference "import:<itemCode>:<siteName>".
CREATE UNIQUE INDEX "Movement_import_opening_reference" ON "Movement"("companyId", "reference") WHERE "type" = 'OPENING' AND "reference" LIKE 'import:%';

ALTER TABLE "ImportRun" ADD CONSTRAINT "ImportRun_counts_check" CHECK ("loaded" + "corrected" + "skipped" = "totalRows" OR "status" <> 'DONE');
