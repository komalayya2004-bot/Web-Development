// Cutting steel bars and pipes (BRD R31-R33, rule 3, acceptance 4).
//
// A cut takes one source (a full bar, or an AVAILABLE offcut), issues the cut
// pieces and keeps the remainder:
// - remainder >= minimum usable length: an AVAILABLE offcut. Its weight stays
//   in the site's GOOD stock with 0 pieces, because it is no longer a full bar.
// - 0 < remainder < minimum: the remainder weight is regraded to SCRAP
//   (REGRADE, WASTAGE_IN_CUTTING) and the offcut is recorded as SCRAPPED.
//
// Ledger rows for a cut (all GOOD at the yard unless noted):
// - one ISSUE per cut piece, weight = cut length x kgPerMetre. For a full bar
//   the first ISSUE also carries pieces -1: the bar leaves the full-bar count.
// - for scrap: REGRADE -remainder (GOOD) and REGRADE +remainder (SCRAP).
// Weight is conserved exactly: source weight = issued weight + remainder weight.
import { AdjustmentReason, MovementType, OffcutStatus, Prisma, SiteType, StockGrade, type Offcut } from '@prisma/client';
import { HttpError, notFound } from '../../lib/http-error.js';
import { prisma } from '../../lib/prisma.js';
import type { RequestContext } from '../auth/request-context.js';
import type { CreateMovementInput } from '../ledger/ledger.schemas.js';
import { postMovements, TX_OPTIONS, type MovementDto } from '../ledger/ledger.service.js';
import { displayNumber, isPipe, standardLengthM, weightForPieces, type UnitItem } from '../units/units.service.js';
import type { CutInput, ListOffcutsQuery } from './cutting.schemas.js';

const { Decimal } = Prisma;
type Decimal = Prisma.Decimal;

/** Rule 3: the shortest usable offcut, in metres. */
export const MIN_OFFCUT_TMT_M = 1;
export const MIN_OFFCUT_PIPE_M = 0.5;

export function minimumOffcutM(item: Pick<UnitItem, 'category' | 'name' | 'code'>): Decimal {
  return new Decimal(isPipe(item) ? MIN_OFFCUT_PIPE_M : MIN_OFFCUT_TMT_M);
}

const round3 = (v: Decimal) => v.toDecimalPlaces(3, Decimal.ROUND_HALF_UP);

export interface OffcutDto {
  id: string;
  itemId: string;
  siteId: string;
  lengthM: number;
  weightKg: number;
  status: OffcutStatus;
  createdByMovementId: string;
  createdAt: Date;
}

export const toOffcutDto = (o: Offcut): OffcutDto => ({
  id: o.id,
  itemId: o.itemId,
  siteId: o.siteId,
  lengthM: Number(o.lengthM),
  weightKg: displayNumber(o.weightKg),
  status: o.status,
  createdByMovementId: o.createdByMovementId,
  createdAt: o.createdAt,
});

export interface CutResult {
  source: { type: 'FULL_BAR' | 'OFFCUT'; offcutId: string | null; lengthM: number; weightKg: number };
  issuedWeightKg: number;
  remainder: { lengthM: number; weightKg: number; status: OffcutStatus | null };
  offcut: OffcutDto | null;
  movements: MovementDto[];
}

export async function cut(ctx: RequestContext, input: CutInput): Promise<CutResult> {
  const { companyId } = ctx;
  return prisma.$transaction(async (tx) => {
    const item = await tx.item.findFirst({
      where: { id: input.itemId, companyId },
      include: { units: { select: { unit: true, factorToBase: true } } },
    });
    if (!item) throw notFound();
    const site = await tx.site.findFirst({ where: { id: input.siteId, companyId }, select: { id: true, type: true } });
    if (!site) throw notFound();
    if (site.type !== SiteType.YARD) throw new HttpError(400, 'Cutting is done at yard sites only');
    if (!item.isSteel || item.kgPerMetre === null) {
      throw new HttpError(400, 'Only steel bars and pipes with a standard weight per metre can be cut');
    }
    const kgPerMetre = new Decimal(item.kgPerMetre);

    // The source: a full bar, or an offcut claimed atomically.
    let sourceLength: Decimal;
    let sourceWeight: Decimal;
    let sourceOffcutId: string | null = null;
    if (input.fromOffcutId) {
      const offcut = await tx.offcut.findFirst({ where: { id: input.fromOffcutId, companyId } });
      if (!offcut) throw notFound();
      if (offcut.itemId !== item.id || offcut.siteId !== site.id) {
        throw new HttpError(400, 'The offcut is not this item at this site');
      }
      const claimed = await tx.offcut.updateMany({
        where: { id: offcut.id, status: OffcutStatus.AVAILABLE },
        data: { status: OffcutStatus.USED },
      });
      if (claimed.count !== 1) throw new HttpError(409, 'The offcut is not available');
      sourceLength = new Decimal(offcut.lengthM);
      sourceWeight = new Decimal(offcut.weightKg);
      sourceOffcutId = offcut.id;
    } else {
      const length = standardLengthM(item);
      if (!length) throw new HttpError(400, 'Standard length is not set for this item');
      sourceLength = length;
      sourceWeight = weightForPieces(item, 1); // same weight as issuing one bar by piece
    }

    const cuts = input.cutLengthsM.map((c) => new Decimal(c.toString()));
    const cutTotal = cuts.reduce((sum, c) => sum.plus(c), new Decimal(0));
    if (cutTotal.greaterThan(sourceLength)) {
      throw new HttpError(400, 'The cut lengths add up to more than the source length', {
        sourceLengthM: Number(sourceLength),
      });
    }
    const remainderLength = sourceLength.minus(cutTotal);

    // Weights: each cut piece rounded once; the remainder takes the rest, so
    // the weight is conserved exactly. If rounding leaves a tiny negative
    // remainder (cuts using almost the whole source), the last piece absorbs it.
    const issued = cuts.map((c) => round3(c.times(kgPerMetre)));
    let remainderWeight = sourceWeight.minus(issued.reduce((sum, w) => sum.plus(w), new Decimal(0)));
    if (remainderWeight.isNegative()) {
      issued[issued.length - 1] = issued[issued.length - 1].plus(remainderWeight);
      remainderWeight = new Decimal(0);
    }
    if (issued.some((w) => !w.greaterThan(0))) throw new HttpError(400, 'A cut piece is too short to weigh');

    const usable = remainderLength.greaterThanOrEqualTo(minimumOffcutM(item));
    const fromFullBar = sourceOffcutId === null;
    const sourceLabel = fromFullBar ? 'a full bar' : `offcut ${Number(sourceLength)} m`;

    const inputs: CreateMovementInput[] = issued.map((w, i) => ({
      itemId: item.id,
      siteId: site.id,
      type: MovementType.ISSUE,
      grade: StockGrade.GOOD,
      quantityBase: -Number(w),
      weightKg: -Number(w),
      pieces: fromFullBar && i === 0 ? -1 : 0,
      reason: `Cut ${Number(cuts[i])} m from ${sourceLabel}`,
      reference: input.reference,
    }));
    const scrap = remainderLength.greaterThan(0) && !usable && remainderWeight.greaterThan(0);
    if (scrap) {
      const note = `Offcut ${Number(remainderLength)} m is below the minimum usable length`;
      for (const [grade, sign] of [[StockGrade.GOOD, -1], [StockGrade.SCRAP, 1]] as const) {
        inputs.push({
          itemId: item.id,
          siteId: site.id,
          type: MovementType.REGRADE,
          grade,
          quantityBase: sign * Number(remainderWeight),
          weightKg: sign * Number(remainderWeight),
          pieces: 0,
          reasonCode: AdjustmentReason.WASTAGE_IN_CUTTING,
          reason: note,
          reference: input.reference,
        });
      }
    }

    const movements = await postMovements(tx, ctx, inputs, { allowRegrade: true });

    let offcut: Offcut | null = null;
    if (remainderLength.greaterThan(0)) {
      offcut = await tx.offcut.create({
        data: {
          companyId,
          itemId: item.id,
          siteId: site.id,
          lengthM: remainderLength,
          weightKg: remainderWeight,
          status: usable ? OffcutStatus.AVAILABLE : OffcutStatus.SCRAPPED,
          // The scrap regrade for a scrapped offcut, else the first cut piece.
          createdByMovementId: scrap ? movements[movements.length - 1].id : movements[0].id,
        },
      });
    }

    return {
      source: {
        type: fromFullBar ? 'FULL_BAR' : 'OFFCUT',
        offcutId: sourceOffcutId,
        lengthM: Number(sourceLength),
        weightKg: displayNumber(sourceWeight),
      },
      issuedWeightKg: displayNumber(issued.reduce((sum, w) => sum.plus(w), new Decimal(0))),
      remainder: {
        lengthM: Number(remainderLength),
        weightKg: displayNumber(remainderWeight),
        status: offcut?.status ?? null,
      },
      offcut: offcut ? toOffcutDto(offcut) : null,
      movements,
    };
  }, TX_OPTIONS);
}

/** AVAILABLE offcuts at least minLengthM long (BRD R32), shortest first. */
export async function listOffcuts(ctx: RequestContext, query: ListOffcutsQuery): Promise<OffcutDto[]> {
  const { companyId } = ctx;
  if (query.itemId && !(await prisma.item.count({ where: { id: query.itemId, companyId } }))) throw notFound();
  if (query.siteId && !(await prisma.site.count({ where: { id: query.siteId, companyId } }))) throw notFound();

  const offcuts = await prisma.offcut.findMany({
    where: {
      companyId,
      itemId: query.itemId,
      siteId: query.siteId,
      status: OffcutStatus.AVAILABLE,
      ...(query.minLengthM !== undefined ? { lengthM: { gte: new Decimal(query.minLengthM.toString()) } } : {}),
    },
    orderBy: [{ lengthM: 'asc' }, { createdAt: 'asc' }],
    take: 200,
  });
  return offcuts.map(toOffcutDto);
}
