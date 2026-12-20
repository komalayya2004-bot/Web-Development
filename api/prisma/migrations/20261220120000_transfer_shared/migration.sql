-- CreateEnum
CREATE TYPE "SiteType" AS ENUM ('YARD', 'SHOWROOM', 'TRANSIT');

-- AlterEnum
ALTER TYPE "MovementType" ADD VALUE 'TRANSIT_LOSS';

-- AlterEnum
ALTER TYPE "UserRole" ADD VALUE 'GENERAL_MANAGER';

-- AlterTable
ALTER TABLE "Item" ADD COLUMN     "yardOnlyTransfer" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Movement" ADD COLUMN     "transferId" UUID;

-- AlterTable: Site.type
-- Existing sites are typed by name: a name containing "Yard" is a YARD, any
-- other is a SHOWROOM. A site already named "In transit" becomes the TRANSIT site.
ALTER TABLE "Site" ADD COLUMN     "type" "SiteType";
UPDATE "Site" SET "type" = CASE
    WHEN lower("name") = 'in transit' THEN 'TRANSIT'::"SiteType"
    WHEN "name" ILIKE '%yard%' THEN 'YARD'::"SiteType"
    ELSE 'SHOWROOM'::"SiteType"
END;
ALTER TABLE "Site" ALTER COLUMN "type" SET NOT NULL;

-- Every company has exactly one TRANSIT site, named "In transit".
INSERT INTO "Site" ("id", "companyId", "name", "type", "createdAt")
SELECT gen_random_uuid(), c."id", 'In transit', 'TRANSIT', CURRENT_TIMESTAMP
FROM "Company" c
WHERE NOT EXISTS (
    SELECT 1 FROM "Site" s WHERE s."companyId" = c."id" AND s."type" = 'TRANSIT'
);

-- At most one TRANSIT site per company (partial index; not expressible in
-- schema.prisma, so it lives only here).
CREATE UNIQUE INDEX "Site_one_transit_per_company" ON "Site"("companyId") WHERE "type" = 'TRANSIT';

-- Users are never assigned to the TRANSIT site.
CREATE FUNCTION "user_site_reject_transit"() RETURNS trigger AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "Site" WHERE "id" = NEW."siteId" AND "type" = 'TRANSIT') THEN
        RAISE EXCEPTION 'Users cannot be assigned to the TRANSIT site.'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "user_site_no_transit"
    BEFORE INSERT OR UPDATE ON "UserSite"
    FOR EACH ROW EXECUTE FUNCTION "user_site_reject_transit"();

-- CreateIndex
CREATE INDEX "Movement_transferId_idx" ON "Movement"("transferId");
