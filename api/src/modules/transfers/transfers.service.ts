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
import { getTransitSite } from '../ledger/transit-site.js';

import {
  dispatchTransferSchema,
  type DispatchTransferInput,
} from './transfers.schemas.js';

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

    const isSteel = category === 'steel';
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

    // Until the Item Master conversion service is available,
    // accept only verified base-unit quantities.
    if (
      line.enteredUnit.trim().toUpperCase() !==
      item.baseUnit.trim().toUpperCase()
    ) {
      throw new HttpError(
        400,
        `Use base unit ${item.baseUnit} for ${item.code}`,
      );
    }

    if (
      !new Prisma.Decimal(line.enteredQuantity.toString())
        .equals(line.quantityBase.toString())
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
