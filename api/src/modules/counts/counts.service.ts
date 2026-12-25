
import { CountStatus, MovementType, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { HttpError, notFound } from '../../lib/http-error.js';
import type { RequestContext } from '../auth/request-context.js';
import { postMovements } from '../ledger/ledger.service.js';

const TX_OPTIONS = { maxWait: 20000, timeout: 20000 };

export async function createCount(
  ctx: RequestContext,
  input: {
    itemId: string;
    siteId: string;
    countedQuantity: number;
  },
) {
  return prisma.$transaction(async (tx) => {
    const item = await tx.item.findFirst({
      where: { id: input.itemId, companyId: ctx.companyId },
    });
    const site = await tx.site.findFirst({
      where: { id: input.siteId, companyId: ctx.companyId },
    });

    if (!item || !site) throw notFound();

    const stock = await tx.movement.aggregate({
      where: {
        companyId: ctx.companyId,
        itemId: input.itemId,
        siteId: input.siteId,
        grade: 'GOOD',
      },
      _sum: { quantityBase: true },
    });

    const systemQuantity = stock._sum.quantityBase ?? new Prisma.Decimal(0);
    const countedQuantity = new Prisma.Decimal(input.countedQuantity);
    const difference = countedQuantity.minus(systemQuantity);

    return tx.count.create({
      data: {
        companyId: ctx.companyId,
        itemId: input.itemId,
        siteId: input.siteId,
        countedQuantity,
        systemQuantity,
        status: difference.isZero()
          ? CountStatus.NO_DIFFERENCE
          : CountStatus.PENDING,
        createdById: ctx.userId,
      },
    });
  }, TX_OPTIONS);
}

export async function approveCount(ctx: RequestContext, countId: string) {
  return prisma.$transaction(async (tx) => {
    const count = await tx.count.findFirst({
      where: { id: countId, companyId: ctx.companyId },
    });

    if (!count) throw notFound();

    if (count.status !== CountStatus.PENDING) {
      throw new HttpError(400, 'Only pending counts can be approved');
    }

    const difference = count.countedQuantity.minus(count.systemQuantity);

    await postMovements(tx, ctx, [
      {
        itemId: count.itemId,
        siteId: count.siteId,
        type: MovementType.COUNT_ADJUSTMENT,
        quantityBase: Number(difference.toFixed(3)),
        reason: 'Approved stock count adjustment',
        reference: `Count ${count.id}`,
      },
    ]);

    return tx.count.update({
      where: { id: count.id },
      data: {
        status: CountStatus.APPROVED,
        approvedById: ctx.userId,
        approvedAt: new Date(),
      },
    });
  }, TX_OPTIONS);
}
