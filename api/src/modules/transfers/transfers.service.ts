import {
  MovementType,
  Prisma,
  SiteType,
  UserRole,
} from '@prisma/client';

import { randomUUID } from 'node:crypto';

import { prisma } from '../../lib/prisma.js';
import { HttpError, notFound } from '../../lib/http-error.js';

import type { RequestContext } from '../auth/request-context.js';

import { postMovements } from '../ledger/ledger.service.js';
import { toBase } from '../units/units.service.js';
import { getTransitSite } from '../ledger/transit-site.js';

import {
  dispatchTransferSchema,
  receiveTransferSchema,
  closeDiscrepancySchema,
  transferIdSchema,
  discrepancyIdSchema,
  type DispatchTransferInput,
  type ReceiveTransferInput,
  type CloseDiscrepancyInput,
} from './transfers.schemas.js';

import type {
  CreateMovementInput,
} from '../ledger/ledger.schemas.js';

const TX_OPTIONS = {
  maxWait: 20_000,
  timeout: 20_000,
};

// Roles permitted to dispatch stock from physical locations.
const DISPATCH_ROLES = new Set<UserRole>([
  UserRole.YARD_SUPERVISOR,
  UserRole.SHOWROOM_MANAGER,
]);

// Verify that the sender can dispatch from the source site.
async function assertDispatchPermission(
  tx: Prisma.TransactionClient,
  ctx: RequestContext,
  sourceSiteId: string,
  sourceSiteType: SiteType,
): Promise<void> {
  if (!DISPATCH_ROLES.has(ctx.role)) {
    throw new HttpError(
      403,
      'You are not permitted to dispatch stock',
    );
  }

  if (
    sourceSiteType === SiteType.YARD &&
    ctx.role !== UserRole.YARD_SUPERVISOR
  ) {
    throw new HttpError(
      403,
      'Only a yard supervisor can dispatch from a yard',
    );
  }

  if (
    sourceSiteType === SiteType.SHOWROOM &&
    ctx.role !== UserRole.SHOWROOM_MANAGER
  ) {
    throw new HttpError(
      403,
      'Only a showroom manager can dispatch from a showroom',
    );
  }

  const assignment = await tx.userSite.findFirst({
    where: {
      userId: ctx.userId,
      siteId: sourceSiteId,
      user: {
        companyId: ctx.companyId,
        active: true,
      },
      site: {
        companyId: ctx.companyId,
      },
    },
  });

  if (!assignment) {
    throw new HttpError(
      403,
      'You are not assigned to the source site',
    );
  }
}

// Validate both physical locations within the caller's company.
async function validateTransferSites(
  tx: Prisma.TransactionClient,
  ctx: RequestContext,
  sourceSiteId: string,
  destinationSiteId: string,
) {
  if (
    sourceSiteId.toLowerCase() ===
    destinationSiteId.toLowerCase()
  ) {
    throw new HttpError(
      400,
      'Source and destination must be different',
    );
  }

  const source = await tx.site.findFirst({
    where: {
      id: sourceSiteId,
      companyId: ctx.companyId,
    },
  });

  const destination = await tx.site.findFirst({
    where: {
      id: destinationSiteId,
      companyId: ctx.companyId,
    },
  });

  if (!source || !destination) {
    throw notFound();
  }

  if (
    source.type === SiteType.TRANSIT ||
    destination.type === SiteType.TRANSIT
  ) {
    throw new HttpError(
      400,
      'Transfers must use physical source and destination sites',
    );
  }

  await assertDispatchPermission(
    tx,
    ctx,
    source.id,
    source.type,
  );

  return { source, destination };
}


async function validateTransferItems(
  tx: Prisma.TransactionClient,
  ctx: RequestContext,
  input: DispatchTransferInput,
  sourceType: SiteType,
  destinationType: SiteType,
) {
  const itemIds = [
    ...new Set(
      input.lines.map((line) => line.itemId.toLowerCase()),
    ),
  ];

  const items = await tx.item.findMany({
    where: {
      companyId: ctx.companyId,
      id: { in: itemIds },
    },
    include: {
      units: {
        select: {
          unit: true,
          factorToBase: true,
        },
      },
    },
  });

  if (items.length !== itemIds.length) {
    throw notFound();
  }

  const itemMap = new Map(
    items.map((item) => [item.id, item]),
  );

  const seen = new Set<string>();

  for (const line of input.lines) {
    const item = itemMap.get(line.itemId.toLowerCase());

    if (!item) {
      throw notFound();
    }

    const key = `${item.id}:${line.grade}`;

    if (seen.has(key)) {
      throw new HttpError(
        400,
        'Duplicate item and grade combination',
      );
    }

    seen.add(key);

    if (!item.active) {
      throw new HttpError(
        400,
        `Item ${item.code} is inactive`,
      );
    }

    const category = item.category?.trim().toLowerCase();

    const isSteel = item.isSteel || category === 'steel';
    const isCement = category === 'cement';

    if (
      (item.yardOnlyTransfer || isSteel || isCement) &&
      sourceType !== SiteType.YARD
    ) {
      throw new HttpError(
        400,
        `${item.code} can only be dispatched from a yard`,
      );
    }

    if (
      isSteel &&
      destinationType !== SiteType.YARD
    ) {
      throw new HttpError(
        400,
        'Steel can only be transferred to another yard',
      );
    }

    if (
      destinationType === SiteType.SHOWROOM &&
      line.grade !== 'GOOD'
    ) {
      throw new HttpError(
        400,
        'Only good stock can be transferred to a showroom',
      );
    }

    // Verify entered quantities using the shared unit conversion service.
    const convertedBase = toBase(
      item,
      line.enteredQuantity,
      line.enteredUnit,
    );

    const suppliedBase = new Prisma.Decimal(line.quantityBase);

    if (
      convertedBase.isZero() ||
      convertedBase.minus(suppliedBase).abs().greaterThan('0.001')
    ) {
      throw new HttpError(
        400,
        `Base quantity does not match entered quantity for ${item.code}`,
      );
    }

    if (isSteel) {
      if (
        line.pieces === undefined ||
        line.weightKg === undefined
      ) {
        throw new HttpError(
          400,
          'Steel transfers require pieces and weight',
        );
      }

      if (
        item.baseUnit.trim().toUpperCase() === 'KG' &&
        !new Prisma.Decimal(line.weightKg.toString())
          .equals(line.quantityBase.toString())
      ) {
        throw new HttpError(
          400,
          'Steel weight must match the base quantity in KG',
        );
      }
    }
  }

  return itemMap;
}

// Creates a transfer and posts all dispatch movements atomically.
export async function dispatchTransfer(
  ctx: RequestContext,
  input: DispatchTransferInput,
) {
  const data = dispatchTransferSchema.parse(input);

  return prisma.$transaction(async (tx) => {
    const { source, destination } =
      await validateTransferSites(
        tx,
        ctx,
        data.sourceSiteId,
        data.destinationSiteId,
      );

    await validateTransferItems(
      tx,
      ctx,
      data,
      source.type,
      destination.type,
    );

    const transitSite = await getTransitSite(
      tx,
      ctx.companyId,
    );

    const transferNumber =
      `TRF-${randomUUID().toUpperCase()}`;

    const transfer = await tx.transfer.create({
      data: {
        companyId: ctx.companyId,
        sourceSiteId: source.id,
        destinationSiteId: destination.id,
        transferNumber,
        status: 'DISPATCHED',

        truckNumber: data.truckNumber,
        driverName: data.driverName,
        weighbridgeSlip: data.weighbridgeSlip,
        notes: data.notes,

        createdById: ctx.userId,
        dispatchedById: ctx.userId,
        dispatchedAt: new Date(),

        lines: {
          create: data.lines.map((line) => ({
            companyId: ctx.companyId,
            itemId: line.itemId.toLowerCase(),
            grade: line.grade,

            dispatchedQuantity:
              line.quantityBase.toString(),

            enteredQuantity:
              line.enteredQuantity.toString(),

            enteredUnit: line.enteredUnit,

            dispatchedPieces: line.pieces,

            dispatchedWeightKg:
              line.weightKg?.toString(),
          })),
        },
      },

      include: {
        lines: true,
      },
    });

    // Every item produces two immutable ledger movements.
    const movements = data.lines.flatMap((line) => {
      const common = {
        itemId: line.itemId.toLowerCase(),
        type: MovementType.TRANSFER_OUT,
        grade: line.grade,
        transferId: transfer.id,
        enteredUnit: line.enteredUnit,
        reference: transfer.transferNumber,
        reason: 'Transfer dispatch',
      };

      return [
        {
          ...common,
          siteId: source.id,
          quantityBase: -line.quantityBase,
          enteredQuantity: -line.enteredQuantity,

          pieces:
            line.pieces === undefined
              ? undefined
              : -line.pieces,

          weightKg:
            line.weightKg === undefined
              ? undefined
              : -line.weightKg,
        },

        {
          ...common,
          siteId: transitSite.id,
          quantityBase: line.quantityBase,
          enteredQuantity: line.enteredQuantity,
          pieces: line.pieces,
          weightKg: line.weightKg,
        },
      ];
    });

    await postMovements(
      tx,
      ctx,
      movements,
      { allowWorkflowTypes: true },
    );

    return transfer;
  }, TX_OPTIONS);
}

// Verify that the receiver is authorized at the destination.
async function assertReceivePermission(
  tx: Prisma.TransactionClient,
  ctx: RequestContext,
  destinationSiteId: string,
  destinationSiteType: SiteType,
): Promise<void> {
  const allowedRole =
    destinationSiteType === SiteType.YARD
      ? UserRole.YARD_SUPERVISOR
      : destinationSiteType === SiteType.SHOWROOM
        ? UserRole.SHOWROOM_MANAGER
        : null;

  if (!allowedRole || ctx.role !== allowedRole) {
    throw new HttpError(
      403,
      'You are not permitted to receive stock at this site',
    );
  }

  const assignment = await tx.userSite.findFirst({
    where: {
      userId: ctx.userId,
      siteId: destinationSiteId,
      user: {
        companyId: ctx.companyId,
        active: true,
        role: allowedRole,
      },
      site: {
        companyId: ctx.companyId,
      },
    },
  });

  if (!assignment) {
    throw new HttpError(
      403,
      'You are not assigned to the destination site',
    );
  }
}

// Prevent concurrent operations on the same transfer.
async function lockTransfer(
  tx: Prisma.TransactionClient,
  companyId: string,
  transferId: string,
): Promise<void> {
  const key =
    `transfer:${companyId}:${transferId.toLowerCase()}`;

  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${key}, 0)
    )
  `;
}

async function validateReceiptTransfer(
  tx: Prisma.TransactionClient,
  ctx: RequestContext,
  transferId: string,
) {
  const transfer = await tx.transfer.findFirst({
    where: {
      id: transferId,
      companyId: ctx.companyId,
    },
    include: {
      sourceSite: true,
      destinationSite: true,
      lines: {
        include: {
          item: {
            include: {
              units: {
                select: {
                  unit: true,
                  factorToBase: true,
                },
              },
            },
          },
        },
      },
    },
  });

  if (!transfer) {
    throw notFound();
  }

  if (
    transfer.sourceSite.companyId !== ctx.companyId ||
    transfer.destinationSite.companyId !== ctx.companyId ||
    transfer.lines.some(
      (line) =>
        line.companyId !== ctx.companyId ||
        line.item.companyId !== ctx.companyId,
    )
  ) {
    throw notFound();
  }

  if (
    transfer.sourceSite.type === SiteType.TRANSIT ||
    transfer.destinationSite.type === SiteType.TRANSIT ||
    transfer.sourceSiteId === transfer.destinationSiteId
  ) {
    throw new HttpError(
      409,
      'Transfer has invalid physical locations',
    );
  }

  await assertReceivePermission(
    tx,
    ctx,
    transfer.destinationSiteId,
    transfer.destinationSite.type,
  );

  if (transfer.status !== 'DISPATCHED') {
    throw new HttpError(
      409,
      'Only dispatched transfers can be received',
    );
  }

  if (
    !transfer.dispatchedAt ||
    !transfer.dispatchedById ||
    transfer.lines.length === 0
  ) {
    throw new HttpError(
      409,
      'Transfer dispatch information is incomplete',
    );
  }

  return transfer;
}

type ReceiptTransfer = Awaited<
  ReturnType<typeof validateReceiptTransfer>
>;

function validateReceiptLines(
  transfer: ReceiptTransfer,
  input: ReceiveTransferInput,
) {
  const lineMap = new Map(
    transfer.lines.map((line) => [line.id, line]),
  );

  const seen = new Set<string>();

  if (input.lines.length !== transfer.lines.length) {
    throw new HttpError(
      400,
      'Every dispatched line must be included in the receipt',
    );
  }

  return input.lines.map((received) => {
    const lineId =
      received.transferLineId.toLowerCase();

    if (seen.has(lineId)) {
      throw new HttpError(
        400,
        'Duplicate transfer line',
      );
    }

    seen.add(lineId);

    const line = lineMap.get(lineId);

    if (!line) {
      throw notFound();
    }

    const quantity = new Prisma.Decimal(
      received.receivedQuantity.toString(),
    );

    const enteredQuantity = new Prisma.Decimal(
      received.receivedEnteredQuantity.toString(),
    );

    if (quantity.greaterThan(line.dispatchedQuantity)) {
      throw new HttpError(
        400,
        `Received quantity exceeds dispatched quantity for ${line.item.code}`,
      );
    }

    // Validate receipt quantities against the item's allowed units.
    const convertedBase = toBase(
      line.item,
      enteredQuantity,
      received.receivedEnteredUnit,
    );

    if (
      convertedBase.isZero() !== quantity.isZero() ||
      convertedBase.minus(quantity).abs().greaterThan('0.001')
    ) {
      throw new HttpError(
        400,
        'Received base quantity does not match entered quantity',
      );
    }

    const quantityDifference =
      line.dispatchedQuantity.minus(quantity);

    let piecesDifference: number | null = null;

    let weightDifferenceKg: Prisma.Decimal | null =
      null;

    if (line.dispatchedPieces !== null) {
      if (received.receivedPieces === undefined) {
        throw new HttpError(
          400,
          'Received pieces are required',
        );
      }

      if (
        received.receivedPieces >
        line.dispatchedPieces
      ) {
        throw new HttpError(
          400,
          'Received pieces exceed dispatched pieces',
        );
      }

      piecesDifference =
        line.dispatchedPieces -
        received.receivedPieces;
    } else if (
      received.receivedPieces !== undefined
    ) {
      throw new HttpError(
        400,
        'Pieces were not recorded during dispatch',
      );
    }

    if (line.dispatchedWeightKg !== null) {
      if (received.receivedWeightKg === undefined) {
        throw new HttpError(
          400,
          'Received weight is required',
        );
      }

      const receivedWeight = new Prisma.Decimal(
        received.receivedWeightKg.toString(),
      );

      if (
        receivedWeight.greaterThan(
          line.dispatchedWeightKg,
        )
      ) {
        throw new HttpError(
          400,
          'Received weight exceeds dispatched weight',
        );
      }

      weightDifferenceKg =
        line.dispatchedWeightKg.minus(receivedWeight);

      if (
        line.item.baseUnit.trim().toUpperCase() === 'KG' &&
        !receivedWeight.equals(quantity)
      ) {
        throw new HttpError(
          400,
          'Received weight must match base quantity in KG',
        );
      }
    } else if (
      received.receivedWeightKg !== undefined
    ) {
      throw new HttpError(
        400,
        'Weight was not recorded during dispatch',
      );
    }

    if (
      quantity.isZero() &&
      (
        (received.receivedPieces ?? 0) > 0 ||
        (received.receivedWeightKg ?? 0) > 0
      )
    ) {
      throw new HttpError(
        400,
        'Zero received quantity cannot contain pieces or weight',
      );
    }

    // The current ledger requires a non-zero base quantity.
    // Reject independent piece/weight discrepancies until
    // the ledger supports their reconciliation.
    if (
      quantityDifference.isZero() &&
      (
        (piecesDifference ?? 0) > 0 ||
        (weightDifferenceKg?.greaterThan(0) ?? false)
      )
    ) {
      throw new HttpError(
        400,
        'Independent piece or weight discrepancy requires reconciliation',
      );
    }

    const hasDiscrepancy =
      quantityDifference.greaterThan(0) ||
      (piecesDifference ?? 0) > 0 ||
      (weightDifferenceKg?.greaterThan(0) ?? false);

    if (
      hasDiscrepancy &&
      !received.discrepancyReason
    ) {
      throw new HttpError(
        400,
        'A discrepancy reason is required for missing stock',
      );
    }

    return {
      line,
      received,
      quantityDifference,
      piecesDifference,
      weightDifferenceKg,
      hasDiscrepancy,
    };
  });
}

// Receives a dispatched transfer exactly once.
export async function receiveTransfer(
  ctx: RequestContext,
  transferId: string,
  input: ReceiveTransferInput,
) {
  const id = transferIdSchema
    .parse(transferId)
    .toLowerCase();

  const data = receiveTransferSchema.parse(input);

  return prisma.$transaction(async (tx) => {
    // Lock before reading the transfer status.
    await lockTransfer(
      tx,
      ctx.companyId,
      id,
    );

    const transfer =
      await validateReceiptTransfer(
        tx,
        ctx,
        id,
      );

    const receiptLines =
      validateReceiptLines(
        transfer,
        data,
      );

    const transitSite = await getTransitSite(
      tx,
      ctx.companyId,
    );

    const movements: CreateMovementInput[] = [];

    for (const entry of receiptLines) {
      const {
        line,
        received,
        quantityDifference,
        piecesDifference,
        weightDifferenceKg,
        hasDiscrepancy,
      } = entry;

      // Verify that this transfer owns the dispatched
      // quantity in transit, not another transfer.
      const balance = await tx.movement.aggregate({
        where: {
          companyId: ctx.companyId,
          transferId: transfer.id,
          itemId: line.itemId,
          siteId: transitSite.id,
          grade: line.grade,
        },
        _sum: {
          quantityBase: true,
          pieces: true,
          weightKg: true,
        },
      });

      const transitQuantity =
        balance._sum.quantityBase ??
        new Prisma.Decimal(0);

      if (
        !transitQuantity.equals(
          line.dispatchedQuantity,
        ) ||
        (
          line.dispatchedPieces !== null &&
          balance._sum.pieces !== line.dispatchedPieces
        ) ||
        (
          line.dispatchedWeightKg !== null &&
          !balance._sum.weightKg?.equals(
            line.dispatchedWeightKg,
          )
        )
      ) {
        throw new HttpError(
          409,
          'Transfer transit balance is inconsistent',
        );
      }

      // Preserve original dispatch information.
      await tx.transferLine.update({
        where: {
          id: line.id,
        },
        data: {
          receivedQuantity:
            received.receivedQuantity.toString(),

          receivedEnteredQuantity:
            received.receivedEnteredQuantity.toString(),

          receivedEnteredUnit:
            received.receivedEnteredUnit,

          receivedPieces:
            received.receivedPieces,

          receivedWeightKg:
            received.receivedWeightKg?.toString(),
        },
      });

      // Zero receipt means nothing reached the destination.
      // Do not create zero-quantity ledger movements.
      if (received.receivedQuantity > 0) {
        const common = {
          itemId: line.itemId,
          type: MovementType.TRANSFER_IN,
          grade: line.grade,
          transferId: transfer.id,
          enteredUnit:
            received.receivedEnteredUnit,
          reference: transfer.transferNumber,
          reason: 'Transfer receipt',
        };

        movements.push(
          {
            ...common,
            siteId: transitSite.id,

            quantityBase:
              -received.receivedQuantity,

            enteredQuantity:
              -received.receivedEnteredQuantity,

            pieces:
              received.receivedPieces === undefined
                ? undefined
                : -received.receivedPieces,

            weightKg:
              received.receivedWeightKg === undefined
                ? undefined
                : -received.receivedWeightKg,
          },

          {
            ...common,
            siteId: transfer.destinationSiteId,

            quantityBase:
              received.receivedQuantity,

            enteredQuantity:
              received.receivedEnteredQuantity,

            pieces:
              received.receivedPieces,

            weightKg:
              received.receivedWeightKg,
          },
        );
      }

      // Missing stock remains visible until GM approval.
      if (hasDiscrepancy) {
        await tx.transferDiscrepancy.create({
          data: {
            companyId: ctx.companyId,
            transferLineId: line.id,
            status: 'OPEN',

            quantityDifference:
              quantityDifference.toString(),

            piecesDifference,

            weightDifferenceKg:
              weightDifferenceKg?.toString(),

            reason:
              received.discrepancyReason!,

            supervisorNote:
              received.supervisorNote,

            raisedById: ctx.userId,
          },
        });
      }
    }

    // All receipt movements must succeed together.
    await postMovements(
      tx,
      ctx,
      movements,
      { allowWorkflowTypes: true },
    );

    // Additional protection against illegal status changes.
    const updated = await tx.transfer.updateMany({
      where: {
        id: transfer.id,
        companyId: ctx.companyId,
        status: 'DISPATCHED',
      },
      data: {
        status: 'RECEIVED',
        receivedById: ctx.userId,
        receivedAt: new Date(),
      },
    });

    if (updated.count !== 1) {
      throw new HttpError(
        409,
        'Transfer status has already changed',
      );
    }

    return tx.transfer.findFirstOrThrow({
      where: {
        id: transfer.id,
        companyId: ctx.companyId,
      },
      include: {
        lines: {
          include: {
            discrepancy: true,
          },
        },
      },
    });
  }, {
    ...TX_OPTIONS,
    isolationLevel:
      Prisma.TransactionIsolationLevel.ReadCommitted,
  });
}

// Only an active General Manager may close discrepancies.
async function assertClosurePermission(
  tx: Prisma.TransactionClient,
  ctx: RequestContext,
): Promise<void> {
  if (ctx.role !== UserRole.GENERAL_MANAGER) {
    throw new HttpError(
      403,
      'Only the General Manager can close discrepancies',
    );
  }

  const manager = await tx.user.findFirst({
    where: {
      id: ctx.userId,
      companyId: ctx.companyId,
      role: UserRole.GENERAL_MANAGER,
      active: true,
    },
    select: {
      id: true,
    },
  });

  if (!manager) {
    throw new HttpError(
      403,
      'General Manager authorization is required',
    );
  }
}

async function validateClosureDiscrepancy(
  tx: Prisma.TransactionClient,
  ctx: RequestContext,
  discrepancyId: string,
) {
  const discrepancy =
    await tx.transferDiscrepancy.findFirst({
      where: {
        id: discrepancyId,
        companyId: ctx.companyId,
      },
      include: {
        transferLine: {
          include: {
            item: true,
            transfer: {
              include: {
                sourceSite: true,
                destinationSite: true,
              },
            },
          },
        },
      },
    });

  if (!discrepancy) {
    throw notFound();
  }

  const line = discrepancy.transferLine;
  const transfer = line.transfer;

  if (
    line.companyId !== ctx.companyId ||
    line.item.companyId !== ctx.companyId ||
    transfer.companyId !== ctx.companyId ||
    transfer.sourceSite.companyId !== ctx.companyId ||
    transfer.destinationSite.companyId !== ctx.companyId
  ) {
    throw notFound();
  }

  if (discrepancy.status !== 'OPEN') {
    throw new HttpError(
      409,
      'Discrepancy has already been closed',
    );
  }

  if (
    discrepancy.closedById !== null ||
    discrepancy.closedAt !== null ||
    discrepancy.lossMovementId !== null ||
    discrepancy.closureReason !== null
  ) {
    throw new HttpError(
      409,
      'Discrepancy closure information is inconsistent',
    );
  }

  if (
    transfer.status !== 'RECEIVED' ||
    !transfer.receivedAt ||
    !transfer.receivedById ||
    line.receivedQuantity === null
  ) {
    throw new HttpError(
      409,
      'Only received transfers can have discrepancies closed',
    );
  }

  const expectedDifference =
    line.dispatchedQuantity.minus(
      line.receivedQuantity,
    );

  if (
    !expectedDifference.equals(
      discrepancy.quantityDifference,
    ) ||
    !expectedDifference.greaterThan(0)
  ) {
    throw new HttpError(
      409,
      'Discrepancy quantity is inconsistent',
    );
  }

  if (
    (line.dispatchedPieces === null) !==
    (line.receivedPieces === null)
  ) {
    throw new HttpError(
      409,
      'Piece information is incomplete',
    );
  }

  const expectedPieces =
    line.dispatchedPieces === null ||
    line.receivedPieces === null
      ? null
      : line.dispatchedPieces -
        line.receivedPieces;

  if (
    expectedPieces !== discrepancy.piecesDifference ||
    (expectedPieces ?? 0) < 0
  ) {
    throw new HttpError(
      409,
      'Discrepancy pieces are inconsistent',
    );
  }

  if (
    (line.dispatchedWeightKg === null) !==
    (line.receivedWeightKg === null)
  ) {
    throw new HttpError(
      409,
      'Weight information is incomplete',
    );
  }

  const expectedWeight =
    line.dispatchedWeightKg === null ||
    line.receivedWeightKg === null
      ? null
      : line.dispatchedWeightKg.minus(
          line.receivedWeightKg,
        );

  if (
    (expectedWeight === null) !==
      (discrepancy.weightDifferenceKg === null) ||
    (
      expectedWeight !== null &&
      (
        !expectedWeight.equals(
          discrepancy.weightDifferenceKg!,
        ) ||
        expectedWeight.lessThan(0)
      )
    )
  ) {
    throw new HttpError(
      409,
      'Discrepancy weight is inconsistent',
    );
  }

  return discrepancy;
}

type ClosureDiscrepancy = Awaited<
  ReturnType<typeof validateClosureDiscrepancy>
>;

function assertSteelWeightTolerance(
  discrepancy: ClosureDiscrepancy,
): void {
  const line = discrepancy.transferLine;

  const isSteel = line.item.isSteel;

  if (!isSteel) {
    return;
  }

  if (
    line.dispatchedWeightKg === null ||
    line.receivedWeightKg === null ||
    !line.dispatchedWeightKg.greaterThan(0)
  ) {
    throw new HttpError(
      409,
      'Steel weight information is incomplete',
    );
  }

  const difference =
    line.dispatchedWeightKg
      .minus(line.receivedWeightKg)
      .abs();

  const tolerance =
    line.dispatchedWeightKg.mul('0.005');

  if (
    difference.greaterThan(tolerance) &&
    !discrepancy.supervisorNote?.trim()
  ) {
    throw new HttpError(
      409,
      'Steel weight difference above 0.5% requires a yard supervisor note',
    );
  }
}
// Closes a discrepancy by recording an approved transit loss.
export async function closeDiscrepancy(
  ctx: RequestContext,
  discrepancyId: string,
  input: CloseDiscrepancyInput,
) {
  const id = discrepancyIdSchema
    .parse(discrepancyId)
    .toLowerCase();

  const data = closeDiscrepancySchema.parse(input);

  return prisma.$transaction(async (tx) => {
    // 1. Verify General Manager authorization.
    await assertClosurePermission(tx, ctx);

    // 2. Locate the owning transfer within the company.
    const existing =
      await tx.transferDiscrepancy.findFirst({
        where: {
          id,
          companyId: ctx.companyId,
          transferLine: {
            companyId: ctx.companyId,
            transfer: {
              companyId: ctx.companyId,
            },
          },
        },
        select: {
          transferLine: {
            select: {
              transferId: true,
            },
          },
        },
      });

    if (!existing) {
      throw notFound();
    }

    // 3. Use the same lock as the receiving workflow.
    await lockTransfer(
      tx,
      ctx.companyId,
      existing.transferLine.transferId,
    );

    // 4. Re-read and validate after acquiring the lock.
    const discrepancy =
      await validateClosureDiscrepancy(
        tx,
        ctx,
        id,
      );

    const line = discrepancy.transferLine;
    const transfer = line.transfer;

    if (
      transfer.id !==
      existing.transferLine.transferId
    ) {
      throw new HttpError(
        409,
        'Discrepancy transfer has changed',
      );
    }

    // 5. Enforce the steel weight tolerance rule.
    assertSteelWeightTolerance(discrepancy);

    const transitSite = await getTransitSite(
      tx,
      ctx.companyId,
    );

    // 6. Verify the remaining stock belongs to
    // this specific transfer and item.
    const balance = await tx.movement.aggregate({
      where: {
        companyId: ctx.companyId,
        transferId: transfer.id,
        itemId: line.itemId,
        siteId: transitSite.id,
        grade: line.grade,
      },
      _sum: {
        quantityBase: true,
        pieces: true,
        weightKg: true,
      },
    });

    const transitQuantity =
      balance._sum.quantityBase ??
      new Prisma.Decimal(0);

    if (
      !transitQuantity.equals(
        discrepancy.quantityDifference,
      ) ||
      balance._sum.pieces !==
        discrepancy.piecesDifference ||
      (
        discrepancy.weightDifferenceKg === null
          ? balance._sum.weightKg !== null
          : !balance._sum.weightKg?.equals(
              discrepancy.weightDifferenceKg,
            )
      )
    ) {
      throw new HttpError(
        409,
        'Discrepancy transit balance is inconsistent',
      );
    }

    // 7. Convert Decimal values without silently
    // losing precision at the ledger boundary.
    const quantityLoss = Number(
      discrepancy.quantityDifference.toString(),
    );

    const weightLoss =
      discrepancy.weightDifferenceKg === null
        ? undefined
        : Number(
            discrepancy.weightDifferenceKg.toString(),
          );

    if (
      !new Prisma.Decimal(
        quantityLoss.toString(),
      ).equals(discrepancy.quantityDifference) ||
      (
        weightLoss !== undefined &&
        !new Prisma.Decimal(
          weightLoss.toString(),
        ).equals(discrepancy.weightDifferenceKg!)
      )
    ) {
      throw new HttpError(
        409,
        'Loss quantity cannot be represented safely',
      );
    }

    // 8. Post a separate immutable loss movement.
    // The source and destination are not changed.
    const [lossMovement] = await postMovements(
      tx,
      ctx,
      [
        {
          itemId: line.itemId,
          siteId: transitSite.id,
          type: MovementType.TRANSIT_LOSS,
          grade: line.grade,

          transferId: transfer.id,

          quantityBase: -quantityLoss,

          enteredQuantity: -quantityLoss,

          enteredUnit: line.item.baseUnit,

          pieces:
            discrepancy.piecesDifference === null
              ? undefined
              : -discrepancy.piecesDifference,

          weightKg:
            weightLoss === undefined
              ? undefined
              : -weightLoss,

          reason: data.closureReason,

          reference: transfer.transferNumber,
        },
      ],
      {
        allowWorkflowTypes: true,
      },
    );

    // 9. Close the discrepancy exactly once.
    const updated =
      await tx.transferDiscrepancy.updateMany({
        where: {
          id,
          companyId: ctx.companyId,
          status: 'OPEN',
          lossMovementId: null,
        },
        data: {
          status: 'CLOSED',

          closedById: ctx.userId,

          closedAt: new Date(),

          closureReason: data.closureReason,

          lossMovementId: lossMovement.id,
        },
      });

    if (updated.count !== 1) {
      throw new HttpError(
        409,
        'Discrepancy has already been closed',
      );
    }

    // 10. Return the completed discrepancy.
    return tx.transferDiscrepancy.findFirstOrThrow({
      where: {
        id,
        companyId: ctx.companyId,
      },
      include: {
        lossMovement: true,
      },
    });
  }, {
    ...TX_OPTIONS,
    isolationLevel:
      Prisma.TransactionIsolationLevel.ReadCommitted,
  });
}