
import { Prisma, SiteType } from '@prisma/client';

import { prisma } from '../../lib/prisma.js';
import { notFound } from '../../lib/http-error.js';

import type { RequestContext } from '../auth/request-context.js';

import {
  transferIdSchema,
  listTransfersQuerySchema,
  listDiscrepanciesQuerySchema,
  type ListTransfersQuery,
  type ListDiscrepanciesQuery,
} from './transfers.schemas.js';

// Ensure the transfer and its related records
// belong to the caller's company.
function companyTransferFilter(
  companyId: string,
): Prisma.TransferWhereInput {
  return {
    companyId,

    sourceSite: { companyId },
    destinationSite: { companyId },

    createdBy: { companyId },

    AND: [
      {
        OR: [
          { dispatchedById: null },
          { dispatchedBy: { companyId } },
        ],
      },
      {
        OR: [
          { receivedById: null },
          { receivedBy: { companyId } },
        ],
      },
    ],

    lines: {
      every: {
        companyId,
        item: { companyId },

        OR: [
          { discrepancy: null },
          {
            discrepancy: {
              companyId,
              raisedBy: { companyId },

              AND: [
                {
                  OR: [
                    { closedById: null },
                    { closedBy: { companyId } },
                  ],
                },
                {
                  OR: [
                    { lossMovementId: null },
                    { lossMovement: { companyId } },
                  ],
                },
              ],
            },
          },
        ],
      },
    },
  };
}

// Safe public information about a user.
const publicUserSelect = {
  id: true,
  name: true,
  role: true,
} satisfies Prisma.UserSelect;

// Safe location information.
const publicSiteSelect = {
  id: true,
  name: true,
  type: true,
} satisfies Prisma.SiteSelect;

// Safe item information.
const publicItemSelect = {
  id: true,
  code: true,
  name: true,
  category: true,
  baseUnit: true,
} satisfies Prisma.ItemSelect;

// Related information required by the frontend.
const transferInclude = {
  sourceSite: {
    select: publicSiteSelect,
  },

  destinationSite: {
    select: publicSiteSelect,
  },

  createdBy: {
    select: publicUserSelect,
  },

  dispatchedBy: {
    select: publicUserSelect,
  },

  receivedBy: {
    select: publicUserSelect,
  },

  lines: {
    orderBy: [
      { createdAt: 'asc' },
      { id: 'asc' },
    ],

    include: {
      item: {
        select: publicItemSelect,
      },

      discrepancy: {
        include: {
          raisedBy: {
            select: publicUserSelect,
          },

          closedBy: {
            select: publicUserSelect,
          },
        },
      },
    },
  },
} satisfies Prisma.TransferInclude;

type TransferReadRecord = Prisma.TransferGetPayload<{
  include: typeof transferInclude;
}>;

// Retrieve transit balances in one grouped ledger query.
async function getTransitBalances(
  tx: Prisma.TransactionClient,
  companyId: string,
  transferIds: string[],
) {
  if (transferIds.length === 0) {
    return [];
  }

  return tx.movement.groupBy({
    by: ['transferId', 'itemId', 'grade'],

    where: {
      companyId,

      transferId: {
        in: transferIds,
      },

      site: {
        companyId,
        type: SiteType.TRANSIT,
      },

      item: {
        companyId,
      },
    },

    _sum: {
      quantityBase: true,
      pieces: true,
      weightKg: true,
    },
  });
}

type TransitBalance = Awaited<
  ReturnType<typeof getTransitBalances>
>[number];

// Preserve exact decimal quantities in API responses.
function decimalString(
  value: Prisma.Decimal | null | undefined,
): string | null {
  return value == null ? null : value.toFixed(3);
}

// Identify the ledger balance belonging to a transfer line.
function transitBalanceKey(
  transferId: string,
  itemId: string,
  grade: string,
): string {
  return `${transferId}:${itemId}:${grade}`;
}

// Index balances for efficient lookup.
function createTransitBalanceMap(
  balances: TransitBalance[],
): Map<string, TransitBalance> {
  const result = new Map<string, TransitBalance>();

  for (const balance of balances) {
    if (balance.transferId === null) {
      continue;
    }

    const key = transitBalanceKey(
      balance.transferId,
      balance.itemId,
      balance.grade,
    );

    result.set(key, balance);
  }

  return result;
}

// Convert discrepancy quantities into exact decimal strings.
function toDiscrepancyDto(
  discrepancy: NonNullable<
    TransferReadRecord['lines'][number]['discrepancy']
  >,
) {
  return {
    ...discrepancy,

    quantityDifference:
      decimalString(discrepancy.quantityDifference),

    weightDifferenceKg:
      decimalString(discrepancy.weightDifferenceKg),
  };
}

// Build the transfer response using actual ledger balances.
function toTransferDto(
  transfer: TransferReadRecord,
  balances: Map<string, TransitBalance>,
) {
  return {
    ...transfer,

    hasOpenDiscrepancy: transfer.lines.some(
      (line) => line.discrepancy?.status === 'OPEN',
    ),

    lines: transfer.lines.map((line) => {
      const key = transitBalanceKey(
        transfer.id,
        line.itemId,
        line.grade,
      );

      const balance = balances.get(key)?._sum;

      const transitQuantity =
        balance?.quantityBase ?? new Prisma.Decimal(0);

      const zero = new Prisma.Decimal(0);

      const travellingQuantity =
        transfer.status === 'DISPATCHED'
          ? transitQuantity
          : zero;

      const unresolvedQuantity =
        line.discrepancy?.status === 'OPEN'
          ? line.discrepancy.quantityDifference
          : zero;

      const confirmedLossQuantity =
        line.discrepancy?.status === 'CLOSED'
          ? line.discrepancy.quantityDifference
          : zero;

      const expectedTransitQuantity =
        transfer.status === 'DISPATCHED'
          ? line.dispatchedQuantity
          : unresolvedQuantity;

      return {
        ...line,

        dispatchedQuantity:
          decimalString(line.dispatchedQuantity),

        receivedQuantity:
          decimalString(line.receivedQuantity),

        enteredQuantity:
          decimalString(line.enteredQuantity),

        receivedEnteredQuantity:
          decimalString(line.receivedEnteredQuantity),

        dispatchedWeightKg:
          decimalString(line.dispatchedWeightKg),

        receivedWeightKg:
          decimalString(line.receivedWeightKg),

        inTransitQuantity:
          decimalString(transitQuantity),

        inTransitPieces:
          balance?.pieces ?? null,

        inTransitWeightKg:
          decimalString(balance?.weightKg),

        travellingQuantity:
          decimalString(travellingQuantity),

        unresolvedQuantity:
          decimalString(unresolvedQuantity),

        confirmedLossQuantity:
          decimalString(confirmedLossQuantity),

        transitBalanceConsistent:
          transitQuantity.equals(expectedTransitQuantity),

        discrepancy: line.discrepancy
          ? toDiscrepancyDto(line.discrepancy)
          : null,
      };
    }),
  };
}

export type TransferDto = ReturnType<typeof toTransferDto>;

// Keep transfer records and ledger balances
// within the same database snapshot.
const READ_TX_OPTIONS = {
  isolationLevel:
    Prisma.TransactionIsolationLevel.RepeatableRead,

  maxWait: 20000,
  timeout: 20000,
};

// List company-scoped transfers with optional filters.
export async function listTransfers(
  ctx: RequestContext,
  input: ListTransfersQuery,
) {
  const query = listTransfersQuerySchema.parse(input);

  return prisma.$transaction(async (tx) => {
    const where: Prisma.TransferWhereInput = {
      AND: [
        companyTransferFilter(ctx.companyId),

        {
          status: query.status,

          sourceSiteId:
            query.sourceSiteId?.toLowerCase(),

          destinationSiteId:
            query.destinationSiteId?.toLowerCase(),

          ...(query.itemId
            ? {
                lines: {
                  some: {
                    companyId: ctx.companyId,

                    itemId: query.itemId.toLowerCase(),
                  },
                },
              }
            : {}),
        },
      ],
    };

    const total = await tx.transfer.count({
      where,
    });

    const transfers = await tx.transfer.findMany({
      where,

      include: transferInclude,

      orderBy: [
        { createdAt: 'desc' },
        { id: 'desc' },
      ],

      skip: query.offset,
      take: query.limit,
    });

    const balances = await getTransitBalances(
      tx,
      ctx.companyId,
      transfers.map((transfer) => transfer.id),
    );

    const balanceMap = createTransitBalanceMap(balances);

    return {
      data: transfers.map((transfer) =>
        toTransferDto(transfer, balanceMap),
      ),

      pagination: {
        total,
        limit: query.limit,
        offset: query.offset,

        hasMore:
          query.offset + transfers.length < total,
      },
    };
  }, READ_TX_OPTIONS);
}

// Retrieve one transfer without exposing another company's data.
export async function getTransfer(
  ctx: RequestContext,
  transferId: string,
) {
  const parsedId = transferIdSchema.safeParse(transferId);

  if (!parsedId.success) {
    throw notFound();
  }

  return prisma.$transaction(async (tx) => {
    const transfer = await tx.transfer.findFirst({
      where: {
        AND: [
          companyTransferFilter(ctx.companyId),

          {
            id: parsedId.data.toLowerCase(),
          },
        ],
      },

      include: transferInclude,
    });

    if (!transfer) {
      throw notFound();
    }

    const balances = await getTransitBalances(
      tx,
      ctx.companyId,
      [transfer.id],
    );

    return toTransferDto(
      transfer,
      createTransitBalanceMap(balances),
    );
  }, READ_TX_OPTIONS);
}

// List discrepancies belonging to the caller's company.
export async function listDiscrepancies(
  ctx: RequestContext,
  input: ListDiscrepanciesQuery,
) {
  const query = listDiscrepanciesQuerySchema.parse(input);

  return prisma.$transaction(async (tx) => {
    const where: Prisma.TransferDiscrepancyWhereInput = {
      companyId: ctx.companyId,

      status: query.status,

      transferLine: {
        companyId: ctx.companyId,

        transferId: query.transferId?.toLowerCase(),

        itemId: query.itemId?.toLowerCase(),

        item: {
          companyId: ctx.companyId,
        },

        transfer: companyTransferFilter(ctx.companyId),
      },
    };

    const total = await tx.transferDiscrepancy.count({
      where,
    });

    const discrepancies =
      await tx.transferDiscrepancy.findMany({
        where,

        include: {
          raisedBy: {
            select: publicUserSelect,
          },

          closedBy: {
            select: publicUserSelect,
          },

          transferLine: {
            include: {
              item: {
                select: publicItemSelect,
              },

              transfer: {
                select: {
                  id: true,
                  transferNumber: true,
                  status: true,

                  sourceSite: {
                    select: publicSiteSelect,
                  },

                  destinationSite: {
                    select: publicSiteSelect,
                  },
                },
              },
            },
          },
        },

        orderBy: [
          { raisedAt: 'desc' },
          { id: 'desc' },
        ],

        skip: query.offset,
        take: query.limit,
      });

    return {
      data: discrepancies.map((discrepancy) => {
        const line = discrepancy.transferLine;

        return {
          ...toDiscrepancyDto(discrepancy),

          transferLine: {
            ...line,

            dispatchedQuantity:
              decimalString(line.dispatchedQuantity),

            receivedQuantity:
              decimalString(line.receivedQuantity),

            enteredQuantity:
              decimalString(line.enteredQuantity),

            receivedEnteredQuantity:
              decimalString(line.receivedEnteredQuantity),

            dispatchedWeightKg:
              decimalString(line.dispatchedWeightKg),

            receivedWeightKg:
              decimalString(line.receivedWeightKg),
          },
        };
      }),

      pagination: {
        total,
        limit: query.limit,
        offset: query.offset,

        hasMore:
          query.offset + discrepancies.length < total,
      },
    };
  }, READ_TX_OPTIONS);
}