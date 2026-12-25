import {
  StockGrade,
  TransferStatus,
  TransferDiscrepancyStatus,
} from '@prisma/client';
import { z } from 'zod';

const MAX_ABS = 1e15;

const decimal3 = z
  .number()
  .finite()
  .nonnegative()
  .refine(
    (v) => v < MAX_ABS,
    'Value is too large',
  )
  .refine(
    (v) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6,
    'Maximum 3 decimal places allowed',
  );

const positiveDecimal3 = decimal3.refine(
  (v) => v > 0,
  'Quantity must be greater than zero',
);

const optionalText = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .optional();

// Individual item being dispatched.
export const dispatchLineSchema = z
  .object({
    itemId: z.string().uuid(),

    grade: z.nativeEnum(StockGrade).default(StockGrade.GOOD),

    quantityBase: positiveDecimal3,

    enteredQuantity: positiveDecimal3,

    enteredUnit: z.string().trim().min(1).max(50),

    pieces: z.number().int().positive().max(2147483647).optional(),

    weightKg: positiveDecimal3.optional(),
  })
  .strict();

// POST /api/v1/transfers
export const dispatchTransferSchema = z
  .object({
    sourceSiteId: z.string().uuid(),

    destinationSiteId: z.string().uuid(),

    truckNumber: optionalText,

    driverName: optionalText,

    weighbridgeSlip: optionalText,

    notes: optionalText,

    lines: z.array(dispatchLineSchema).min(1).max(100),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.sourceSiteId === data.destinationSiteId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['destinationSiteId'],
        message: 'Source and destination must be different',
      });
    }

    const seen = new Set<string>();

    data.lines.forEach((line, index) => {
      const key = `${line.itemId}:${line.grade}`;

      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['lines', index, 'itemId'],
          message: 'Duplicate item and grade combination',
        });
      }

      seen.add(key);
    });
  });

// Individual item being received.
export const receiveLineSchema = z
  .object({
    transferLineId: z.string().uuid(),

    receivedQuantity: decimal3,

    receivedEnteredQuantity: decimal3,

    receivedEnteredUnit: z.string().trim().min(1).max(50),

    receivedPieces: z.number().int().nonnegative().max(2147483647).optional(),

    receivedWeightKg: decimal3.optional(),

    discrepancyReason: optionalText,

    supervisorNote: optionalText,
  })
  .strict();

// POST /api/v1/transfers/:id/receive
export const receiveTransferSchema = z
  .object({
    lines: z.array(receiveLineSchema).min(1).max(100),
  })
  .strict()
  .superRefine((data, ctx) => {
    const seen = new Set<string>();

    data.lines.forEach((line, index) => {
      if (seen.has(line.transferLineId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['lines', index, 'transferLineId'],
          message: 'Duplicate transfer line',
        });
      }

      seen.add(line.transferLineId);
    });
  });

// General Manager discrepancy closure.
export const closeDiscrepancySchema = z
  .object({
    closureReason: z.string().trim().min(1).max(500),
  })
  .strict();

export const transferIdSchema = z.string().uuid();

export const discrepancyIdSchema = z.string().uuid();

// TypeScript input types.
export type DispatchTransferInput = z.infer<
  typeof dispatchTransferSchema
>;

export type ReceiveTransferInput = z.infer<
  typeof receiveTransferSchema
>;

export type CloseDiscrepancyInput = z.infer<
  typeof closeDiscrepancySchema
>;

// Pagination for transfer retrieval.
const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),

  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

// GET /api/v1/transfers
export const listTransfersQuerySchema = paginationSchema
  .extend({
    status: z.nativeEnum(TransferStatus).optional(),

    sourceSiteId: z.string().uuid().optional(),

    destinationSiteId: z.string().uuid().optional(),

    itemId: z.string().uuid().optional(),
  })
  .strict();

// GET /api/v1/transfers/discrepancies
export const listDiscrepanciesQuerySchema = paginationSchema
  .extend({
    status: z.nativeEnum(TransferDiscrepancyStatus).optional(),

    transferId: z.string().uuid().optional(),

    itemId: z.string().uuid().optional(),
  })
  .strict();

export type ListTransfersQuery = z.infer<
  typeof listTransfersQuerySchema
>;

export type ListDiscrepanciesQuery = z.infer<
  typeof listDiscrepanciesQuerySchema
>;
