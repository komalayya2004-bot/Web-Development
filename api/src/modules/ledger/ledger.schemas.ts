import { MovementType, StockGrade } from '@prisma/client';
import { z } from 'zod';

const MAX_ABS = 1e15; // Decimal(18,3) holds up to 15 integer digits.

const hasAtMost3Decimals = (v: number) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6;

const decimal3 = z
  .number()
  .finite()
  .refine((v) => Math.abs(v) < MAX_ABS, 'Value is too large')
  .refine(hasAtMost3Decimals, 'At most 3 decimal places');

const optionalText = z.string().trim().min(1).max(500).optional();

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
    reason: optionalText,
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

/** One movement as the ledger service accepts it (see postMovements). */
export const movementInputSchema = movementObject.superRefine((m, ctx) => checkQuantityEntry(m, ctx, false));

export type CreateMovementInput = z.infer<typeof movementInputSchema>;

/** Body of POST /api/v1/movements. A transferId cannot be sent over HTTP. */
export const createMovementSchema = movementObject
  .omit({ transferId: true })
  .strict()
  .superRefine((m, ctx) => checkQuantityEntry(m, ctx, true));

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
