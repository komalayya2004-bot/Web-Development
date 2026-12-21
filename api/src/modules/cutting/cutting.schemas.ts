import { z } from 'zod';

const MAX_LENGTH_M = 1e6;
const hasAtMost3Decimals = (v: number) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6;

const lengthM = z
  .number()
  .finite()
  .positive()
  .refine((v) => v < MAX_LENGTH_M, 'Value is too large')
  .refine(hasAtMost3Decimals, 'At most 3 decimal places');

/** Body of POST /api/v1/cuts. Give exactly one source: fromFullBar or fromOffcutId. */
export const cutSchema = z
  .object({
    itemId: z.string().uuid(),
    siteId: z.string().uuid(),
    fromFullBar: z.literal(true).optional(),
    fromOffcutId: z.string().uuid().optional(),
    // Lengths of the pieces to issue, in metres.
    cutLengthsM: z.array(lengthM).min(1).max(50),
    reference: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine((c) => (c.fromFullBar === true) !== (c.fromOffcutId !== undefined), {
    message: 'Give exactly one source: fromFullBar: true or fromOffcutId',
  });

export type CutInput = z.infer<typeof cutSchema>;

export const listOffcutsQuerySchema = z.object({
  itemId: z.string().uuid().optional(),
  siteId: z.string().uuid().optional(),
  minLengthM: z.coerce.number().finite().nonnegative().optional(),
});

export type ListOffcutsQuery = z.infer<typeof listOffcutsQuerySchema>;
