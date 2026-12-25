// Regrading stock (BRD R35, R36, rules 7 and 9): GOOD -> SECONDS, GOOD ->
// SCRAP or SECONDS -> SCRAP, with a reason from the fixed list. One entry above
// the limit (more than 20 boxes, 100 kg or Rs 10,000 at cost) needs an ADMIN.
import { AdjustmentReason, MovementType, Prisma, StockGrade, UserRole } from '@prisma/client';
import { z } from 'zod';
import { HttpError, notFound } from '../../lib/http-error.js';
import { prisma } from '../../lib/prisma.js';
import type { RequestContext } from '../auth/request-context.js';
import { averageReceiptCost } from '../ledger/costing.js';
import { OTHER_NEEDS_NOTE } from '../ledger/ledger.schemas.js';
import { postMovements, TX_OPTIONS, type MovementDto } from '../ledger/ledger.service.js';
import { displayNumber, factorToBase, resolveQuantities, type UnitItem } from '../units/units.service.js';

const { Decimal } = Prisma;
type Decimal = Prisma.Decimal;

/** Rule 7: one regrade above any of these needs an administrator. */
export const REGRADE_LIMIT = { boxes: 20, kg: 100, valueAtCost: 10_000 } as const;
export const ABOVE_LIMIT_MESSAGE = 'Regrading above the limit needs an administrator';

const hasAtMost3Decimals = (v: number) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6;

/** Body of POST /api/v1/regrades. quantity is positive; it is in enteredUnit, or the base unit. */
export const regradeSchema = z
  .object({
    itemId: z.string().uuid(),
    siteId: z.string().uuid(),
    quantity: z.number().finite().positive().refine((v) => v < 1e15, 'Value is too large').refine(hasAtMost3Decimals, 'At most 3 decimal places'),
    enteredUnit: z.string().trim().min(1).max(50).optional(),
    fromGrade: z.enum([StockGrade.GOOD, StockGrade.SECONDS]).default(StockGrade.GOOD),
    toGrade: z.enum([StockGrade.SECONDS, StockGrade.SCRAP]),
    reasonCode: z.nativeEnum(AdjustmentReason),
    note: z.string().trim().min(1).max(500).optional(),
    reference: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (r.fromGrade === r.toGrade) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'fromGrade and toGrade must differ', path: ['toGrade'] });
    }
    if (r.reasonCode === AdjustmentReason.OTHER && !r.note) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: OTHER_NEEDS_NOTE, path: ['note'] });
    }
  });

export type RegradeInput = z.infer<typeof regradeSchema>;

export interface RegradeResult {
  quantityBase: number;
  // The rule 7 measures of this entry; null where they do not apply.
  boxes: number | null;
  kg: number | null;
  valueAtCost: number | null;
  aboveLimit: boolean;
  movements: MovementDto[];
}

/** baseQty expressed in `unit`, or null when the item does not allow that unit. */
function inUnit(item: UnitItem, baseQty: Decimal, unit: string): Decimal | null {
  try {
    return baseQty.div(factorToBase(item, unit));
  } catch {
    return null;
  }
}

export async function regrade(ctx: RequestContext, input: RegradeInput): Promise<RegradeResult> {
  const { companyId } = ctx;
  return prisma.$transaction(async (tx) => {
    const item = await tx.item.findFirst({
      where: { id: input.itemId, companyId },
      include: { units: { select: { unit: true, factorToBase: true } } },
    });
    if (!item) throw notFound();

    const entry = input.enteredUnit
      ? { enteredQuantity: input.quantity, enteredUnit: input.enteredUnit }
      : { quantityBase: input.quantity };
    const { quantityBase } = resolveQuantities(item, entry);

    // Rule 7 limit.
    const boxes = inUnit(item, quantityBase, 'BOX');
    const kg = inUnit(item, quantityBase, 'KG');
    const avgCost = (await averageReceiptCost(tx, companyId, [item.id])).get(item.id) ?? null;
    const value = avgCost ? quantityBase.times(avgCost) : null;
    const aboveLimit =
      (boxes?.greaterThan(REGRADE_LIMIT.boxes) ?? false) ||
      (kg?.greaterThan(REGRADE_LIMIT.kg) ?? false) ||
      (value?.greaterThan(REGRADE_LIMIT.valueAtCost) ?? false);
    if (aboveLimit && ctx.role !== UserRole.ADMIN) throw new HttpError(403, ABOVE_LIMIT_MESSAGE);

    const leg = (grade: StockGrade, sign: 1 | -1) => ({
      itemId: item.id,
      siteId: input.siteId,
      type: MovementType.REGRADE,
      grade,
      ...(input.enteredUnit
        ? { enteredQuantity: sign * input.quantity, enteredUnit: input.enteredUnit }
        : { quantityBase: sign * input.quantity }),
      reasonCode: input.reasonCode,
      reason: input.note,
      reference: input.reference,
    });
    const movements = await postMovements(tx, ctx, [leg(input.fromGrade, -1), leg(input.toGrade, 1)], {
      allowRegrade: true,
    });

    return {
      quantityBase: displayNumber(quantityBase),
      boxes: boxes ? displayNumber(boxes) : null,
      kg: kg ? displayNumber(kg) : null,
      valueAtCost: value ? Number(value.toFixed(2)) : null,
      aboveLimit,
      movements,
    };
  }, TX_OPTIONS);
}
