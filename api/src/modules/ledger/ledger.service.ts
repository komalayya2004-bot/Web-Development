// The ledger is append-only. This module deliberately has no function that
// updates or deletes a movement; corrections are new REVERSAL movements.
import { MovementType, Prisma, SiteType, StockGrade, type Movement } from '@prisma/client';
import { HttpError, notFound } from '../../lib/http-error.js';
import { prisma } from '../../lib/prisma.js';
import { movementInputSchema, type CreateMovementInput, type ListMovementsQuery } from './ledger.schemas.js';
import type { RequestContext } from '../auth/request-context.js';
import { displayNumber, fromBase, normalizeUnit, resolveQuantities, toBase, type ResolvedQuantities } from '../units/units.service.js';
import { verifiedTransferMovementSchema } from './ledger.schemas.js';

// 50+ concurrent writers on one stock bucket queue on the advisory lock, so
// allow more than Prisma's defaults (2s wait for a connection, 5s per tx).
export const TX_OPTIONS = { maxWait: 20_000, timeout: 20_000 };

const toNumber = (value: Prisma.Decimal | null | undefined): number =>
  value ? Number(value.toFixed(3)) : 0;

export type MovementDto = ReturnType<typeof toMovementDto>;

export function toMovementDto(m: Movement) {
  return {
    ...m,
    quantityBase: toNumber(m.quantityBase),
    weightKg: m.weightKg === null ? null : toNumber(m.weightKg),
    enteredQuantity: m.enteredQuantity === null ? null : toNumber(m.enteredQuantity),
    unitCost: m.unitCost === null ? null : Number(m.unitCost),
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

export const REGRADE_ONLY_MESSAGE = 'Regrades must be created through the regrades or cutting workflow';

export interface PostMovementsOptions {
  /**
   * Allows TRANSFER_OUT, TRANSFER_IN, TRANSIT_LOSS and movements on the
   * TRANSIT site. Only service code (the transfers workflow) may pass true;
   * no HTTP route may set it from a request.
   */
  allowWorkflowTypes?: boolean;
  /**
   * Allows REGRADE movements. Only the regrades and cutting services pass
   * true, so the rule 7 approval limit cannot be bypassed through
   * POST /api/v1/movements.
   */
  allowRegrade?: boolean;
}

function usesVerifiedTransferQuantity(
  input: CreateMovementInput,
  options: PostMovementsOptions,
): boolean {
  return (
    options.allowWorkflowTypes === true &&
    WORKFLOW_ONLY_TYPES.has(input.type) &&
    input.transferId !== undefined &&
    input.quantityBase !== undefined &&
    (
      input.enteredQuantity !== undefined ||
      input.enteredUnit !== undefined
    )
  );
}

interface Bucket {
  itemId: string;
  siteId: string;
  grade: StockGrade;
  delta: Prisma.Decimal;
  // Steel only: net change in pieces.
  steel: boolean;
  piecesDelta: number;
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
 * 3. Each entry is converted to the stored quantities (resolveQuantities in
 *    the units module): a quantity entered in another unit becomes
 *    quantityBase, rounded to 3 decimals once; steel always gets both pieces
 *    and weightKg. 400 for a unit the item does not allow.
 * 4. A transaction-scoped advisory lock is taken for every affected bucket, in
 *    sorted order so concurrent callers cannot deadlock.
 * 5. Each bucket is re-summed under its lock; if the net change would take any
 *    bucket below zero, 409 "Insufficient stock" is thrown, and for steel the
 *    same is done for pieces (409 "Insufficient pieces"). The caller's whole
 *    transaction then rolls back.
 * 6. The movements are inserted, with the caller as actor.
 */
export async function postMovements(
  tx: Prisma.TransactionClient,
  ctx: RequestContext,
  inputs: CreateMovementInput[],
  options: PostMovementsOptions = {},
): Promise<MovementDto[]> {
  const { companyId, userId } = ctx;
  const movements = inputs.map((input) =>
  usesVerifiedTransferQuantity(input, options)
    ? verifiedTransferMovementSchema.parse(input)
    : movementInputSchema.parse(input),
);
  if (movements.length === 0) return [];

  // 1. Everything must belong to the caller's company.
  const itemIds = [...new Set(movements.map((m) => m.itemId))];
  const siteIds = [...new Set(movements.map((m) => m.siteId))];
  const reversedIds = [...new Set(movements.flatMap((m) => (m.reversesMovementId ? [m.reversesMovementId] : [])))];

  const items = await tx.item.findMany({
    where: { id: { in: itemIds }, companyId },
    include: { units: { select: { unit: true, factorToBase: true } } },
  });
  if (items.length !== itemIds.length) throw notFound();
  const itemById = new Map(items.map((item) => [item.id, item]));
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

  // Regrades only through their workflows (rule 7 approval, rule 9 reason).
  if (!options.allowRegrade && movements.some((m) => m.type === MovementType.REGRADE)) {
    throw new HttpError(400, REGRADE_ONLY_MESSAGE);
  }

  // 3. Convert every entry to what is stored.
  const resolved: ResolvedQuantities[] = movements.map((m) => {
    const item = itemById.get(m.itemId)!;

    if (!usesVerifiedTransferQuantity(m, options)) {
      return resolveQuantities(item, m);
    }

    const enteredQuantity = new Prisma.Decimal(
      m.enteredQuantity!,
    );

    const enteredUnit = normalizeUnit(m.enteredUnit!);

    const quantity = resolveQuantities(item, {
      quantityBase: m.quantityBase,
      pieces: m.pieces,
      weightKg: m.weightKg,
    });

   // Independently verify the entered quantity against the base quantity.
    const convertedBase = toBase(item, enteredQuantity, enteredUnit);

    if (
      convertedBase.isZero() ||
      convertedBase.isNegative() !== quantity.quantityBase.isNegative() ||
      convertedBase.minus(quantity.quantityBase).abs().greaterThan('0.001')
    ) {
      throw new HttpError(
        400,
        'Verified transfer quantities do not match',
      );
    }

    return {
      ...quantity,
      enteredQuantity,
      enteredUnit,
    };
  });

  // 4. Lock every affected bucket in a stable order.
  const buckets = new Map<string, Bucket>();
  movements.forEach((m, i) => {
    const grade = m.grade ?? StockGrade.GOOD;
    const key = `ledger:${companyId}:${m.itemId}:${m.siteId}:${grade}`;
    const steel = itemById.get(m.itemId)!.isSteel;
    const bucket = buckets.get(key) ?? {
      itemId: m.itemId,
      siteId: m.siteId,
      grade,
      delta: new Prisma.Decimal(0),
      steel,
      piecesDelta: 0,
    };
    bucket.delta = bucket.delta.plus(resolved[i].quantityBase);
    bucket.piecesDelta += resolved[i].pieces ?? 0;
    buckets.set(key, bucket);
  });
  const keys = [...buckets.keys()].sort();
  for (const key of keys) {
    // Released automatically on commit or rollback.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  // 5. Re-sum each bucket under its lock. Steel: pieces can never go below zero either.
  for (const key of keys) {
    const { itemId, siteId, grade, delta, steel, piecesDelta } = buckets.get(key)!;
    const { _sum } = await tx.movement.aggregate({
      where: { companyId, itemId, siteId, grade },
      _sum: { quantityBase: true, pieces: true },
    });
    const current = _sum.quantityBase ?? new Prisma.Decimal(0);
    if (current.plus(delta).lessThan(0)) {
      throw new HttpError(409, 'Insufficient stock', { available: toNumber(current) });
    }
    const currentPieces = _sum.pieces ?? 0;
    if (steel && currentPieces + piecesDelta < 0) {
      throw new HttpError(409, 'Insufficient pieces', { availablePieces: currentPieces });
    }
  }

  // 6. Insert, in the order given.
  const created: Movement[] = [];
  for (const [i, m] of movements.entries()) {
    const q = resolved[i];
    created.push(
      await tx.movement.create({
        data: {
          companyId,
          itemId: m.itemId,
          siteId: m.siteId,
          type: m.type,
          grade: m.grade ?? StockGrade.GOOD,
          quantityBase: q.quantityBase,
          pieces: q.pieces,
          weightKg: q.weightKg,
          enteredQuantity: q.enteredQuantity,
          enteredUnit: q.enteredUnit,
          reason: m.reason,
          reasonCode: m.reasonCode,
          unitCost: m.unitCost === undefined ? undefined : new Prisma.Decimal(m.unitCost.toString()),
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
  // Available stock is GOOD only (BRD R35, acceptance 2): seconds and scrap are never available.
  available: number;
  // Steel only: whole pieces in GOOD stock.
  pieces?: number;
  seconds: number;
  scrap: number;
}

export interface StockOnHand {
  productId: string;
  // Only when a unit was asked for: every quantity is shown in it.
  unit?: string;
  sites: SiteStock[];
  inTransit: number;
}

/**
 * Stock on hand per site and grade, derived only by summing movements. The
 * TRANSIT site is not listed; its GOOD balance is reported as inTransit.
 * With `unit` (BRD R7), every quantity is shown in that unit, rounded to 3
 * decimals (400 if the item does not allow it). Steel items also show the
 * GOOD pieces per site.
 */
export async function getStock(ctx: RequestContext, productId: string, unit?: string): Promise<StockOnHand> {
  const item = await prisma.item.findFirst({
    where: { id: productId, companyId: ctx.companyId },
    include: { units: { select: { unit: true, factorToBase: true } } },
  });
  if (!item) throw notFound();
  const show = (base: Prisma.Decimal) => (unit ? fromBase(item, base, unit) : displayNumber(base));
  if (unit) show(new Prisma.Decimal(0)); // 400 for a unit the item does not allow, before any query

  const [sites, sums] = await Promise.all([
    prisma.site.findMany({
      where: { companyId: ctx.companyId },
      select: { id: true, name: true, type: true },
      orderBy: { name: 'asc' },
    }),
    prisma.movement.groupBy({
      by: ['siteId', 'grade'],
      where: { companyId: ctx.companyId, itemId: productId },
      _sum: { quantityBase: true, pieces: true },
    }),
  ]);

  const sumFor = (siteId: string, grade: StockGrade) =>
    sums.find((s) => s.siteId === siteId && s.grade === grade)?._sum.quantityBase ?? new Prisma.Decimal(0);
  const piecesFor = (siteId: string) =>
    sums.find((s) => s.siteId === siteId && s.grade === StockGrade.GOOD)?._sum.pieces ?? 0;

  const transitSites = sites.filter((site) => site.type === SiteType.TRANSIT);
  const stockSites = sites.filter((site) => site.type !== SiteType.TRANSIT);

  return {
    productId,
    ...(unit ? { unit: normalizeUnit(unit) } : {}),
    sites: stockSites.map((site) => ({
      siteId: site.id,
      siteName: site.name,
      good: show(sumFor(site.id, StockGrade.GOOD)),
      available: show(sumFor(site.id, StockGrade.GOOD)),
      ...(item.isSteel ? { pieces: piecesFor(site.id) } : {}),
      seconds: show(sumFor(site.id, StockGrade.SECONDS)),
      scrap: show(sumFor(site.id, StockGrade.SCRAP)),
    })),
    inTransit: show(
      transitSites.reduce((sum, site) => sum.plus(sumFor(site.id, StockGrade.GOOD)), new Prisma.Decimal(0)),
    ),
  };
}
