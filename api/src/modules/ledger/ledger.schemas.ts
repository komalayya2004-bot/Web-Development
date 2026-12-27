import { AdjustmentReason, MovementType, StockGrade } from '@prisma/client';
import { z } from 'zod';

const MAX_ABS = 1e15; // Decimal(18,3) holds up to 15 integer digits.

const hasAtMost3Decimals = (v: number) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6;

const decimal3 = z
  .number()
  .finite()
  .refine((v) => Math.abs(v) < MAX_ABS, 'Value is too large')
  .refine(hasAtMost3Decimals, 'At most 3 decimal places');

const optionalText = z.string().trim().min(1).max(500).optional();

const hasAtMost4Decimals = (v: number) => Math.abs(v * 1e4 - Math.round(v * 1e4)) < 1e-6;

/** Cost per base unit (rule 4): not negative, at most 4 decimals. */
export const unitCostSchema = z
  .number()
  .finite()
  .nonnegative()
  .refine((v) => v < 1e14, 'Value is too large')
  .refine(hasAtMost4Decimals, 'At most 4 decimal places');

/** Movement types that may carry a unitCost. */
const COSTED_TYPES: ReadonlySet<MovementType> = new Set([MovementType.RECEIPT, MovementType.OPENING]);

export const OTHER_NEEDS_NOTE = 'Reason OTHER needs a note';

const nonZero = (name: string) => decimal3.refine((v) => v !== 0, `${name} cannot be zero`);

const movementObject = z
  .object({
    itemId: z.string().uuid(),
    siteId: z.string().uuid(),
    type: z.nativeEnum(MovementType),
    grade: z.nativeEnum(StockGrade).optional(),
    // All quantities are signed: positive adds stock, negative removes stock.
    // Give exactly one of: quantityBase; enteredQuantity + enteredUnit; or
    // (steel only) weightKg + pieces. See resolveQuantities in the units module.
    quantityBase: nonZero('quantityBase').optional(),
    pieces: z.number().int().optional(),
    weightKg: decimal3.optional(),
    // Entry in any unit the item allows (BRD R27); converted to quantityBase.
    enteredQuantity: nonZero('enteredQuantity').optional(),
    enteredUnit: z.string().trim().min(1).max(50).optional(),
    // Note. Required when reasonCode is OTHER (rule 9).
    reason: optionalText,
    reasonCode: z.nativeEnum(AdjustmentReason).optional(),
    // Cost per base unit; RECEIPT and OPENING only.
    unitCost: unitCostSchema.optional(),
    reference: optionalText,
    reversesMovementId: z.string().uuid().optional(),
    // Set only by the transfers workflow.
    transferId: z.string().uuid().optional(),
  })
  .strict(); // Unknown keys (for example actorId) are rejected, never stored.

type MovementObject = z.infer<typeof movementObject>;

const ONE_WAY = 'Give exactly one of: quantityBase, enteredQuantity with enteredUnit, or weightKg with pieces';

/** Exactly one way of giving the quantity. pieces and weightKg may come with quantityBase only from service code. */
function checkQuantityEntry(m: Partial<MovementObject>, ctx: z.RefinementCtx, http: boolean) {
  const base = m.quantityBase !== undefined;
  const entered = m.enteredQuantity !== undefined || m.enteredUnit !== undefined;
  const steel = m.weightKg !== undefined || m.pieces !== undefined;
  if (entered && (m.enteredQuantity === undefined || m.enteredUnit === undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'enteredQuantity and enteredUnit go together' });
  }
  const ways = [base, entered, steel && !base && !entered].filter(Boolean).length;
  if (ways !== 1 || (base && entered) || (steel && entered) || (http && steel && base)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: ONE_WAY });
  }
  if (!base && !entered && steel && (m.weightKg === undefined || m.pieces === undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'weightKg and pieces go together' });
  }
}

/** Rule 9 and rule 4 checks shared by the service and HTTP schemas. */
function checkReasonAndCost(m: Partial<MovementObject>, ctx: z.RefinementCtx) {
  if (m.reasonCode === AdjustmentReason.OTHER && !m.reason) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: OTHER_NEEDS_NOTE, path: ['reason'] });
  }
  if (m.unitCost !== undefined && m.type !== undefined && !COSTED_TYPES.has(m.type)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'unitCost can be set only on RECEIPT or OPENING', path: ['unitCost'] });
  }
}

/** One movement as the ledger service accepts it (see postMovements). */
export const movementInputSchema = movementObject.superRefine((m, ctx) => {
  checkQuantityEntry(m, ctx, false);
  checkReasonAndCost(m, ctx);
});

export type CreateMovementInput = z.infer<typeof movementInputSchema>;

/** Body of POST /api/v1/movements. A transferId cannot be sent over HTTP. */
export const createMovementSchema = movementObject
  .omit({ transferId: true })
  .strict()
  .superRefine((m, ctx) => {
    checkQuantityEntry(m, ctx, true);
    checkReasonAndCost(m, ctx);
  });

export const listMovementsQuerySchema = z.object({
  itemId: z.string().uuid().optional(),
  siteId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export type ListMovementsQuery = z.infer<typeof listMovementsQuerySchema>;

export const stockQuerySchema = z.object({
  productId: z.string().uuid(),
  // Optional: show every quantity in this unit (BRD R7), rounded to 3 decimals.
  unit: z.string().trim().min(1).max(50).optional(),
});
// Internal validation for verified transfer movements.
// This schema must never be used by the public ledger routes.
export const verifiedTransferMovementSchema =
  movementObject.superRefine((m, ctx) => {
    const isTransferMovement =
      m.type === MovementType.TRANSFER_OUT ||
      m.type === MovementType.TRANSFER_IN ||
      m.type === MovementType.TRANSIT_LOSS;

    if (
      !isTransferMovement ||
      m.transferId === undefined ||
      m.quantityBase === undefined ||
      m.enteredQuantity === undefined ||
      m.enteredUnit === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Invalid verified transfer movement',
      });
    }

    checkReasonAndCost(m, ctx);
  });