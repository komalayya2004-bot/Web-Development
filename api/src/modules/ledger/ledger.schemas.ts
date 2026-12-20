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

/** One movement as the ledger service accepts it (see postMovements). */
export const movementInputSchema = z
  .object({
    itemId: z.string().uuid(),
    siteId: z.string().uuid(),
    type: z.nativeEnum(MovementType),
    grade: z.nativeEnum(StockGrade).optional(),
    // Signed: positive adds stock, negative removes stock.
    quantityBase: decimal3.refine((v) => v !== 0, 'quantityBase cannot be zero'),
    pieces: z.number().int().optional(),
    weightKg: decimal3.optional(),
    enteredQuantity: decimal3.optional(),
    enteredUnit: z.string().trim().min(1).max(50).optional(),
    reason: optionalText,
    reference: optionalText,
    reversesMovementId: z.string().uuid().optional(),
    // Set only by the transfers workflow.
    transferId: z.string().uuid().optional(),
  })
  .strict(); // Unknown keys (for example actorId) are rejected, never stored.

export type CreateMovementInput = z.infer<typeof movementInputSchema>;

/** Body of POST /api/v1/movements. A transferId cannot be sent over HTTP. */
export const createMovementSchema = movementInputSchema.omit({ transferId: true }).strict();

export const listMovementsQuerySchema = z.object({
  itemId: z.string().uuid().optional(),
  siteId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export type ListMovementsQuery = z.infer<typeof listMovementsQuerySchema>;

export const stockQuerySchema = z.object({
  productId: z.string().uuid(),
});
