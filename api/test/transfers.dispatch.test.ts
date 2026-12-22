
import type { Server } from 'node:http';

import {
  MovementType,
  SiteType,
  StockGrade,
  UserRole,
} from '@prisma/client';

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';

import type { RequestContext } from
  '../src/modules/auth/request-context.js';

import {
  createMovement,
  getStock,
} from '../src/modules/ledger/ledger.service.js';

import { dispatchTransfer } from
  '../src/modules/transfers/transfers.service.js';

import type { DispatchTransferInput } from
  '../src/modules/transfers/transfers.schemas.js';

import {
  createTenant,
  resetDatabase,
  type Tenant,
} from './helpers.js';

let server: Server;
let a: Tenant;
let ctx: RequestContext;
let showroomId: string;

function validDispatch(
  quantity = 20,
): DispatchTransferInput {
  return {
    sourceSiteId: a.siteId,
    destinationSiteId: showroomId,
    lines: [
      {
        itemId: a.itemId,
        grade: StockGrade.GOOD,
        quantityBase: quantity,
        enteredQuantity: quantity,
        enteredUnit: 'BOX',
      },
    ],
  };
}

async function stock(itemId = a.itemId) {
  const result = await getStock(ctx, itemId);

  return {
    yard: result.sites.find(
      (site) => site.siteId === a.siteId,
    )?.good,

    showroom: result.sites.find(
      (site) => site.siteId === showroomId,
    )?.good,

    inTransit: result.inTransit,
  };
}

async function createSecondItem() {
  const item = await prisma.item.create({
    data: {
      companyId: a.companyId,
      code: 'CEM-50',
      name: 'Cement 50kg',
      category: 'Cement',
      baseUnit: 'BAG',
      yardOnlyTransfer: true,
    },
  });

  await createMovement(ctx, {
    itemId: item.id,
    siteId: a.siteId,
    type: MovementType.OPENING,
    quantityBase: 30,
  });

  return item;
}

describe('Transfers dispatch service', () => {
  beforeAll(() => {
    // These tests truncate tables.
    // Never allow them to run against staging.
    if (
      process.env.DATABASE_URL !==
      'postgresql://stockroom:stockroom@127.0.0.1:5432/stockroom_test'
    ) {
      throw new Error('Unsafe test database');
    }

    server = createApp().listen(0);
  });

  beforeEach(async () => {
    await resetDatabase();

    a = await createTenant(
      server,
      'Company A',
      UserRole.YARD_SUPERVISOR,
    );

    ctx = {
      companyId: a.companyId,
      userId: a.userId,
      role: UserRole.YARD_SUPERVISOR,
    };

    const showroom = await prisma.site.create({
      data: {
        companyId: a.companyId,
        name: 'Company A showroom',
        type: SiteType.SHOWROOM,
      },
    });

    showroomId = showroom.id;

    await createMovement(ctx, {
      itemId: a.itemId,
      siteId: a.siteId,
      type: MovementType.OPENING,
      quantityBase: 100,
    });

    await createMovement(ctx, {
      itemId: a.itemId,
      siteId: showroomId,
      type: MovementType.OPENING,
      quantityBase: 50,
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
    }

    await Promise.allSettled([
      prisma.$disconnect(),
      redis.quit(),
    ]);
  });

  // TEST 1
  it('dispatches stock and creates a DISPATCHED transfer', async () => {
    const transfer = await dispatchTransfer(
      ctx,
      validDispatch(),
    );

    expect(transfer.status).toBe('DISPATCHED');
    expect(transfer.companyId).toBe(a.companyId);
    expect(transfer.createdById).toBe(a.userId);
    expect(transfer.dispatchedById).toBe(a.userId);
    expect(transfer.dispatchedAt).not.toBeNull();

    expect(transfer.lines).toHaveLength(1);

    expect(
      Number(transfer.lines[0].dispatchedQuantity),
    ).toBe(20);

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 50,
      inTransit: 20,
    });
  });

  // TEST 2
  it('creates two linked immutable ledger movements', async () => {
    const transfer = await dispatchTransfer(
      ctx,
      validDispatch(),
    );

    const movements = await prisma.movement.findMany({
      where: {
        companyId: a.companyId,
        transferId: transfer.id,
      },
    });

    expect(movements).toHaveLength(2);

    const source = movements.find(
      (m) => m.siteId === a.siteId,
    );

    const transit = movements.find(
      (m) => m.siteId === a.transitSiteId,
    );

    expect(Number(source?.quantityBase)).toBe(-20);
    expect(Number(transit?.quantityBase)).toBe(20);

    expect(
      movements.every(
        (m) =>
          m.actorId === a.userId &&
          m.type === MovementType.TRANSFER_OUT,
      ),
    ).toBe(true);
  });

  // TEST 3
  it('dispatches multiple items in one transfer', async () => {
    const cement = await createSecondItem();
    const input = validDispatch();

    input.lines.push({
      itemId: cement.id,
      grade: StockGrade.GOOD,
      quantityBase: 10,
      enteredQuantity: 10,
      enteredUnit: 'BAG',
    });

    const transfer = await dispatchTransfer(ctx, input);

    expect(transfer.lines).toHaveLength(2);

    expect(
      await prisma.movement.count({
        where: { transferId: transfer.id },
      }),
    ).toBe(4);

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 50,
      inTransit: 20,
    });

    expect(await stock(cement.id)).toEqual({
      yard: 20,
      showroom: 0,
      inTransit: 10,
    });
  });

  // TEST 4
  it('rejects insufficient stock', async () => {
    await expect(
      dispatchTransfer(ctx, validDispatch(101)),
    ).rejects.toMatchObject({
      status: 409,
      message: 'Insufficient stock',
    });

    expect(await stock()).toEqual({
      yard: 100,
      showroom: 50,
      inTransit: 0,
    });

    expect(await prisma.transfer.count()).toBe(0);
  });

  // TEST 5
  it('rolls back the entire multi-item dispatch', async () => {
    const cement = await createSecondItem();
    const input = validDispatch();

    input.lines.push({
      itemId: cement.id,
      grade: StockGrade.GOOD,
      quantityBase: 31,
      enteredQuantity: 31,
      enteredUnit: 'BAG',
    });

    const before = await prisma.movement.count();

    await expect(
      dispatchTransfer(ctx, input),
    ).rejects.toMatchObject({ status: 409 });

    expect(await prisma.transfer.count()).toBe(0);
    expect(await prisma.transferLine.count()).toBe(0);

    expect(await prisma.movement.count()).toBe(before);

    expect((await stock()).yard).toBe(100);
    expect((await stock()).inTransit).toBe(0);
    expect((await stock(cement.id)).yard).toBe(30);
  });

  // TEST 6
  it('rejects a viewer attempting to dispatch', async () => {
    await prisma.user.update({
      where: { id: a.userId },
      data: { role: UserRole.VIEWER },
    });

    const viewerCtx = {
      ...ctx,
      role: UserRole.VIEWER,
    };

    await expect(
      dispatchTransfer(viewerCtx, validDispatch()),
    ).rejects.toMatchObject({ status: 403 });
  });

  // TEST 7
  it('rejects dispatch from an unassigned site', async () => {
    await prisma.userSite.deleteMany({
      where: {
        userId: a.userId,
        siteId: a.siteId,
      },
    });

    await expect(
      dispatchTransfer(ctx, validDispatch()),
    ).rejects.toMatchObject({ status: 403 });
  });

  // TEST 8
  it('rejects a destination from another company', async () => {
    const b = await createTenant(server, 'Company B');

    const input = validDispatch();
    input.destinationSiteId = b.siteId;

    await expect(
      dispatchTransfer(ctx, input),
    ).rejects.toMatchObject({ status: 404 });
  });

  // TEST 9
  it('rejects an item from another company', async () => {
    const b = await createTenant(server, 'Company B');

    const input = validDispatch();
    input.lines[0].itemId = b.itemId;

    await expect(
      dispatchTransfer(ctx, input),
    ).rejects.toMatchObject({ status: 404 });
  });

  // TEST 10
  it('rejects inactive items', async () => {
    await prisma.item.update({
      where: { id: a.itemId },
      data: { active: false },
    });

    await expect(
      dispatchTransfer(ctx, validDispatch()),
    ).rejects.toMatchObject({ status: 400 });
  });

  // TEST 11
  it('rejects a manually selected transit destination', async () => {
    const input = validDispatch();
    input.destinationSiteId = a.transitSiteId;

    await expect(
      dispatchTransfer(ctx, input),
    ).rejects.toMatchObject({ status: 400 });
  });

  // TEST 12
  it('rejects mismatched base quantities', async () => {
    const input = validDispatch();
    input.lines[0].enteredQuantity = 10;

    await expect(
      dispatchTransfer(ctx, input),
    ).rejects.toMatchObject({ status: 400 });
  });

  // TEST 13
  it('rejects steel transfers to a showroom', async () => {
    await prisma.item.update({
      where: { id: a.itemId },
      data: {
        category: 'Steel',
        baseUnit: 'KG',
        yardOnlyTransfer: true,
      },
    });

    const input = validDispatch();

    input.lines[0].enteredUnit = 'KG';
    input.lines[0].pieces = 2;
    input.lines[0].weightKg = 20;

    await expect(
      dispatchTransfer(ctx, input),
    ).rejects.toMatchObject({ status: 400 });
  });

  // TEST 14
  it('rejects cement dispatch from a showroom', async () => {
    await prisma.item.update({
      where: { id: a.itemId },
      data: {
        category: 'Cement',
        baseUnit: 'BAG',
        yardOnlyTransfer: true,
      },
    });

    await prisma.user.update({
      where: { id: a.userId },
      data: { role: UserRole.SHOWROOM_MANAGER },
    });

    await prisma.userSite.create({
      data: {
        userId: a.userId,
        siteId: showroomId,
      },
    });

    const input = validDispatch();

    input.sourceSiteId = showroomId;
    input.destinationSiteId = a.siteId;
    input.lines[0].enteredUnit = 'BAG';

    await expect(
      dispatchTransfer(
        { ...ctx, role: UserRole.SHOWROOM_MANAGER },
        input,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  // TEST 15
  it('prevents negative stock during concurrent dispatches', async () => {
    const results = await Promise.allSettled([
      dispatchTransfer(ctx, validDispatch(70)),
      dispatchTransfer(ctx, validDispatch(70)),
    ]);

    const successful = results.filter(
      (r) => r.status === 'fulfilled',
    );

    const failed = results.filter(
      (r) => r.status === 'rejected',
    );

    expect(successful).toHaveLength(1);
    expect(failed).toHaveLength(1);

    for (const result of failed) {
      expect(result.reason).toMatchObject({
        status: 409,
      });
    }

    expect(await stock()).toEqual({
      yard: 30,
      showroom: 50,
      inTransit: 70,
    });

    expect(await prisma.transfer.count()).toBe(1);
  });
});
