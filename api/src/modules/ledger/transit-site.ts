import { SiteType, type Prisma, type Site } from '@prisma/client';

export const TRANSIT_SITE_NAME = 'In transit';

/**
 * The company's TRANSIT site ("In transit"), which holds stock between a
 * transfer's dispatch and its receipt. Every company has exactly one (a partial
 * unique index enforces it); it is created here if missing. Call inside a
 * transaction: the advisory lock that stops two callers creating it at once is
 * held until that transaction ends.
 */
export async function getTransitSite(tx: Prisma.TransactionClient, companyId: string): Promise<Site> {
  const existing = await tx.site.findFirst({ where: { companyId, type: SiteType.TRANSIT } });
  if (existing) return existing;

  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`transit-site:${companyId}`}, 0))`;
  return (
    (await tx.site.findFirst({ where: { companyId, type: SiteType.TRANSIT } })) ??
    tx.site.create({ data: { companyId, name: TRANSIT_SITE_NAME, type: SiteType.TRANSIT } })
  );
}
