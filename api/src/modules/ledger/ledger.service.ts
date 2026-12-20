// The ledger is append-only. This module deliberately has no function that
// updates or deletes a movement; corrections are new REVERSAL movements.
import { MovementType, Prisma, SiteType, StockGrade, type Movement } from '@prisma/client';
import { HttpError, notFound } from '../../lib/http-error.js';
import { prisma } from '../../lib/prisma.js';
import { movementInputSchema, type CreateMovementInput, type ListMovementsQuery } from './ledger.schemas.js';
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

/** Movement types only the transfers workflow may post (with allowWorkflowTypes). */
export const WORKFLOW_ONLY_TYPES: ReadonlySet<MovementType> = new Set([
  MovementType.TRANSFER_OUT,
  MovementType.TRANSFER_IN,
  MovementType.TRANSIT_LOSS,
]);

export const WORKFLOW_ONLY_MESSAGE = 'Transfer movements must be created through the transfers workflow';

export interface PostMovementsOptions {
  /**
   * Allows TRANSFER_OUT, TRANSFER_IN, TRANSIT_LOSS and movements on the
   * TRANSIT site. Only service code (the transfers workflow) may pass true;
   * no HTTP route may set it from a request.
   */
  allowWorkflowTypes?: boolean;
}

interface Bucket {
  itemId: string;
  siteId: string;
  grade: StockGrade;
  delta: Prisma.Decimal;
}

/**
 * Appends several movements as one unit, inside the caller's transaction (it
 * does not open one). Stock in a (company, item, site, grade) bucket can never
 * go below zero (BRD R11), the TRANSIT site included:
 *
 * 1. Every item, site and reversed movement must belong to the caller's
 *    company (404 otherwise).
 * 2. Workflow-only types and the TRANSIT site are refused with 400 unless
 *    options.allowWorkflowTypes is true.
 * 3. A transaction-scoped advisory lock is taken for every affected bucket, in
 *    sorted order so concurrent callers cannot deadlock.
 * 4. Each bucket is re-summed under its lock; if the net change would take any
 *    bucket below zero, 409 "Insufficient stock" is thrown and the caller's
 *    whole transaction rolls back.
 * 5. The movements are inserted, with the caller as actor.
 */
export async function postMovements(
  tx: Prisma.TransactionClient,
  ctx: RequestContext,
  inputs: CreateMovementInput[],
  options: PostMovementsOptions = {},
): Promise<MovementDto[]> {
  const { companyId, userId } = ctx;
  const movements = inputs.map((input) => movementInputSchema.parse(input));
  if (movements.length === 0) return [];

  // 1. Everything must belong to the caller's company.
  const itemIds = [...new Set(movements.map((m) => m.itemId))];
  const siteIds = [...new Set(movements.map((m) => m.siteId))];
  const reversedIds = [...new Set(movements.flatMap((m) => (m.reversesMovementId ? [m.reversesMovementId] : [])))];

  const items = await tx.item.count({ where: { id: { in: itemIds }, companyId } });
  if (items !== itemIds.length) throw notFound();
  const sites = await tx.site.findMany({ where: { id: { in: siteIds }, companyId }, select: { id: true, type: true } });
  if (sites.length !== siteIds.length) throw notFound();
  if (reversedIds.length > 0) {
    const reversed = await tx.movement.count({ where: { id: { in: reversedIds }, companyId } });
    if (reversed !== reversedIds.length) throw notFound();
  }

  // 2. Transfer movements only through the transfers workflow.
  if (!options.allowWorkflowTypes) {
    const transitSiteIds = new Set(sites.filter((s) => s.type === SiteType.TRANSIT).map((s) => s.id));
    if (movements.some((m) => WORKFLOW_ONLY_TYPES.has(m.type) || transitSiteIds.has(m.siteId))) {
      throw new HttpError(400, WORKFLOW_ONLY_MESSAGE);
    }
  }

  // 3. Lock every affected bucket in a stable order.
  const buckets = new Map<string, Bucket>();
  for (const m of movements) {
    const grade = m.grade ?? StockGrade.GOOD;
    const key = `ledger:${companyId}:${m.itemId}:${m.siteId}:${grade}`;
    const bucket = buckets.get(key) ?? { itemId: m.itemId, siteId: m.siteId, grade, delta: new Prisma.Decimal(0) };
    bucket.delta = bucket.delta.plus(m.quantityBase.toString());
    buckets.set(key, bucket);
  }
  const keys = [...buckets.keys()].sort();
  for (const key of keys) {
    // Released automatically on commit or rollback.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  // 4. Re-sum each bucket under its lock.
  for (const key of keys) {
    const { itemId, siteId, grade, delta } = buckets.get(key)!;
    const { _sum } = await tx.movement.aggregate({
      where: { companyId, itemId, siteId, grade },
      _sum: { quantityBase: true },
    });
    const current = _sum.quantityBase ?? new Prisma.Decimal(0);
    if (current.plus(delta).lessThan(0)) {
      throw new HttpError(409, 'Insufficient stock', { available: toNumber(current) });
    }
  }

  // 5. Insert, in the order given.
  const created: Movement[] = [];
  for (const m of movements) {
    created.push(
      await tx.movement.create({
        data: {
          companyId,
          itemId: m.itemId,
          siteId: m.siteId,
          type: m.type,
          grade: m.grade ?? StockGrade.GOOD,
          quantityBase: new Prisma.Decimal(m.quantityBase.toString()),
          pieces: m.pieces,
          weightKg: m.weightKg?.toString(),
          enteredQuantity: m.enteredQuantity?.toString(),
          enteredUnit: m.enteredUnit,
          reason: m.reason,
          reference: m.reference,
          reversesMovementId: m.reversesMovementId,
          transferId: m.transferId,
          actorId: userId, // Always the caller, never the input.
        },
      }),
    );
  }
  return created.map(toMovementDto);
}

/**
 * Appends one movement in its own transaction (POST /api/v1/movements). Never
 * allows workflow-only types: those come only from the transfers workflow.
 */
export async function createMovement(ctx: RequestContext, input: CreateMovementInput): Promise<MovementDto> {
  const [movement] = await prisma.$transaction((tx) => postMovements(tx, ctx, [input]), TX_OPTIONS);
  return movement;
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

/**
 * Stock on hand per site and grade, derived only by summing movements. The
 * TRANSIT site is not listed; its GOOD balance is reported as inTransit.
 */
export async function getStock(ctx: RequestContext, productId: string): Promise<StockOnHand> {
  await assertItemInCompany(ctx.companyId, productId);

  const [sites, sums] = await Promise.all([
    prisma.site.findMany({
      where: { companyId: ctx.companyId },
      select: { id: true, name: true, type: true },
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

  const transitSites = sites.filter((site) => site.type === SiteType.TRANSIT);
  const stockSites = sites.filter((site) => site.type !== SiteType.TRANSIT);

  return {
    productId,
    sites: stockSites.map((site) => ({
      siteId: site.id,
      siteName: site.name,
      good: sumFor(site.id, StockGrade.GOOD),
      seconds: sumFor(site.id, StockGrade.SECONDS),
      scrap: sumFor(site.id, StockGrade.SCRAP),
    })),
    inTransit: Number(
      transitSites.reduce((sum, site) => sum + sumFor(site.id, StockGrade.GOOD), 0).toFixed(3),
    ),
  };
}
