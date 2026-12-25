import { Prisma } from '@prisma/client';

/**
 * Average cost per base unit of each item's RECEIPT and OPENING movements
 * that carry a unitCost, weighted by quantity, company-wide (all sites), up to
 * and including `upTo` (default: now). Items with no costed receipt are left
 * out of the map.
 *
 * This is the "average receipt cost" simplification (see docs/decision-log.md):
 * cost is kept per receipt (rule 4), but valuation does not yet follow which
 * receipt lot a unit of stock came from.
 */
export async function averageReceiptCost(
  db: Prisma.TransactionClient,
  companyId: string,
  itemIds: string[],
  upTo: Date = new Date(),
): Promise<Map<string, Prisma.Decimal>> {
  if (itemIds.length === 0) return new Map();
  const rows = await db.$queryRaw<{ itemId: string; avg: Prisma.Decimal | null }[]>`
    SELECT "itemId"::text AS "itemId",
           SUM("unitCost" * "quantityBase") / NULLIF(SUM("quantityBase"), 0) AS "avg"
    FROM "Movement"
    WHERE "companyId" = ${companyId}::uuid
      AND "itemId" = ANY(${itemIds}::uuid[])
      AND "type" IN ('RECEIPT', 'OPENING')
      AND "unitCost" IS NOT NULL
      AND "quantityBase" > 0
      AND "createdAt" <= ${upTo}
    GROUP BY "itemId"`;
  return new Map(rows.filter((r) => r.avg !== null).map((r) => [r.itemId, new Prisma.Decimal(r.avg!)]));
}
