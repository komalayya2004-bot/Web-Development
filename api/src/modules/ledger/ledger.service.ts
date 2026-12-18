// The ledger is append-only. This module deliberately has no function that
// updates or deletes a movement; corrections are new REVERSAL movements.
import { Prisma, StockGrade, type Movement } from '@prisma/client';
import { HttpError, notFound } from '../../lib/http-error.js';
import { prisma } from '../../lib/prisma.js';
import type { CreateMovementInput, ListMovementsQuery } from './ledger.schemas.js';
import type { RequestContext } from '../auth/request-context.js';

// 50+ concurrent writers on one stock bucket queue on the advisory lock, so
// allow more than Prisma's defaults (2s wait for a connection, 5s per tx).
const TX_OPTIONS = { maxWait: 20_000, timeout: 20_000 };

const toNumber = (value: Prisma.Decimal | null | undefined): number =>
  value ? Number(value.toFixed(3)) : 0;

export type MovementDto = ReturnType<typeof toMovementDto>;

export function toMovementDto(m: Movement) {
  return {
    ...m,
    quantityBase: toNumber(m.quantityBase),
    weightKg: m.weightKg === null ? null : toNumber(m.weightKg),
    enteredQuantity: m.enteredQuantity === null ? null : toNumber(m.enteredQuantity),
  };
}

async function assertItemInCompany(companyId: string, itemId: string) {
  const item = await prisma.item.findFirst({ where: { id: itemId, companyId }, select: { id: true } });
  if (!item) throw notFound();
}

async function assertSiteInCompany(companyId: string, siteId: string) {
  const site = await prisma.site.findFirst({ where: { id: siteId, companyId }, select: { id: true } });
  if (!site) throw notFound();
}

export async function getMovement(ctx: RequestContext, id: string): Promise<MovementDto> {
  const movement = await prisma.movement.findFirst({ where: { id, companyId: ctx.companyId } });
  if (!movement) throw notFound();
  return toMovementDto(movement);
}

/**
 * Appends a movement. Stock in a (company, item, site, grade) bucket can never
 * go below zero (BRD R11): writers to the same bucket are serialised with a
 * transaction-scoped advisory lock, and the balance is re-summed under the lock.
 */
export async function createMovement(ctx: RequestContext, input: CreateMovementInput): Promise<MovementDto> {
  const { companyId, userId } = ctx;
  const grade = input.grade ?? StockGrade.GOOD;

  await assertItemInCompany(companyId, input.itemId);
  await assertSiteInCompany(companyId, input.siteId);
  if (input.reversesMovementId) {
    const reversed = await prisma.movement.findFirst({
      where: { id: input.reversesMovementId, companyId },
      select: { id: true },
    });
    if (!reversed) throw notFound();
  }

  const quantity = new Prisma.Decimal(input.quantityBase.toString());
  const lockKey = `ledger:${companyId}:${input.itemId}:${input.siteId}:${grade}`;

  const movement = await prisma.$transaction(async (tx) => {
    // Released automatically on commit or rollback.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;

    const { _sum } = await tx.movement.aggregate({
      where: { companyId, itemId: input.itemId, siteId: input.siteId, grade },
      _sum: { quantityBase: true },
    });
    const current = _sum.quantityBase ?? new Prisma.Decimal(0);

    if (current.plus(quantity).lessThan(0)) {
      throw new HttpError(409, 'Insufficient stock', { available: toNumber(current) });
    }

    return tx.movement.create({
      data: {
        companyId,
        itemId: input.itemId,
        siteId: input.siteId,
        type: input.type,
        grade,
        quantityBase: quantity,
        pieces: input.pieces,
        weightKg: input.weightKg?.toString(),
        enteredQuantity: input.enteredQuantity?.toString(),
        enteredUnit: input.enteredUnit,
        reason: input.reason,
        reference: input.reference,
        reversesMovementId: input.reversesMovementId,
        actorId: userId, // Always the caller, never the request body.
      },
    });
  }, TX_OPTIONS);

  return toMovementDto(movement);
}

export async function listMovements(ctx: RequestContext, query: ListMovementsQuery): Promise<MovementDto[]> {
  if (query.itemId) await assertItemInCompany(ctx.companyId, query.itemId);
  if (query.siteId) await assertSiteInCompany(ctx.companyId, query.siteId);

  const movements = await prisma.movement.findMany({
    where: { companyId: ctx.companyId, itemId: query.itemId, siteId: query.siteId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit,
  });
  return movements.map(toMovementDto);
}

export interface SiteStock {
  siteId: string;
  siteName: string;
  good: number;
  seconds: number;
  scrap: number;
}

export interface StockOnHand {
  productId: string;
  sites: SiteStock[];
  inTransit: number;
}

/** Stock on hand per site and grade, derived only by summing movements. */
export async function getStock(ctx: RequestContext, productId: string): Promise<StockOnHand> {
  await assertItemInCompany(ctx.companyId, productId);

  const [sites, sums] = await Promise.all([
    prisma.site.findMany({
      where: { companyId: ctx.companyId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.movement.groupBy({
      by: ['siteId', 'grade'],
      where: { companyId: ctx.companyId, itemId: productId },
      _sum: { quantityBase: true },
    }),
  ]);

  const sumFor = (siteId: string, grade: StockGrade) =>
    toNumber(sums.find((s) => s.siteId === siteId && s.grade === grade)?._sum.quantityBase);

  return {
    productId,
    sites: sites.map((site) => ({
      siteId: site.id,
      siteName: site.name,
      good: sumFor(site.id, StockGrade.GOOD),
      seconds: sumFor(site.id, StockGrade.SECONDS),
      scrap: sumFor(site.id, StockGrade.SCRAP),
    })),
    // TODO(transfers): sum the in-transit bucket once TRANSFER_OUT/TRANSFER_IN
    // movements and transit tracking are built.
    inTransit: 0,
  };
}
