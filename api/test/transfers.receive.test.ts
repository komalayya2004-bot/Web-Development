
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';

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
  postMovements,
} from '../src/modules/ledger/ledger.service.js';

import {
  dispatchTransfer,
  receiveTransfer,
} from '../src/modules/transfers/transfers.service.js';

import type {
  DispatchTransferInput,
  ReceiveTransferInput,
} from '../src/modules/transfers/transfers.schemas.js';

import {
  createTenant,
  resetDatabase,
  type Tenant,
} from './helpers.js';

let server: Server;
let a: Tenant;
let sender: RequestContext;
let receiver: RequestContext;
let showroomId: string;

type DispatchedTransfer = Awaited<
  ReturnType<typeof dispatchTransfer>
>;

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

function validReceipt(
  transfer: DispatchedTransfer,
): ReceiveTransferInput {
  return {
    lines: transfer.lines.map((line) => ({
      transferLineId: line.id,
      receivedQuantity:
        Number(line.dispatchedQuantity),
      receivedEnteredQuantity:
        Number(line.enteredQuantity),
      receivedEnteredUnit: line.enteredUnit,
      receivedPieces:
        line.dispatchedPieces ?? undefined,
      receivedWeightKg:
        line.dispatchedWeightKg === null
          ? undefined
          : Number(line.dispatchedWeightKg),
    })),
  };
}

function partialReceipt(
  transfer: DispatchedTransfer,
  quantity: number,
): ReceiveTransferInput {
  const input = validReceipt(transfer);

  input.lines[0].receivedQuantity = quantity;
  input.lines[0].receivedEnteredQuantity = quantity;
  input.lines[0].discrepancyReason =
    'Stock missing during transport';

  return input;
}

async function stock(itemId = a.itemId) {
  const result = await getStock(sender, itemId);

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

  await createMovement(sender, {
    itemId: item.id,
    siteId: a.siteId,
    type: MovementType.OPENING,
    quantityBase: 30,
  });

  return item;
}

async function dispatchMultiple() {
  const cement = await createSecondItem();
  const input = validDispatch();

  input.lines.push({
    itemId: cement.id,
    grade: StockGrade.GOOD,
    quantityBase: 10,
    enteredQuantity: 10,
    enteredUnit: 'BAG',
  });

  const transfer = await dispatchTransfer(
    sender,
    input,
  );

  return { transfer, cement };
}

describe('Transfers receive service', () => {
  beforeAll(() => {
    // Tests truncate database tables.
    // Never run against staging or production.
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

    sender = {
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

    const senderUser =
      await prisma.user.findUniqueOrThrow({
        where: { id: a.userId },
      });

    const receiverUser = await prisma.user.create({
      data: {
        companyId: a.companyId,
        name: 'Test showroom manager',
        email: `receiver-${randomUUID()}@example.test`,
        passwordHash: senderUser.passwordHash,
        role: UserRole.SHOWROOM_MANAGER,
        active: true,
      },
    });

    await prisma.userSite.create({
      data: {
        userId: receiverUser.id,
        siteId: showroomId,
      },
    });

    receiver = {
      companyId: a.companyId,
      userId: receiverUser.id,
      role: UserRole.SHOWROOM_MANAGER,
    };

    await createMovement(sender, {
      itemId: a.itemId,
      siteId: a.siteId,
      type: MovementType.OPENING,
      quantityBase: 100,
    });

    await createMovement(sender, {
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
  it('receives a dispatched transfer in full', async () => {
    const transfer = await dispatchTransfer(
      sender,
      validDispatch(),
    );

    const result = await receiveTransfer(
      receiver,
      transfer.id,
      validReceipt(transfer),
    );

    expect(result.status).toBe('RECEIVED');

    expect(
      Number(result.lines[0].receivedQuantity),
    ).toBe(20);

    expect(result.lines[0].discrepancy).toBeNull();

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 70,
      inTransit: 0,
    });
  });

  // TEST 2
  it('records a partial receipt and open discrepancy', async () => {
    const transfer = await dispatchTransfer(
      sender,
      validDispatch(),
    );

    const result = await receiveTransfer(
      receiver,
      transfer.id,
      partialReceipt(transfer, 18),
    );

    expect(result.status).toBe('RECEIVED');

    const line = result.lines[0];

    expect(Number(line.receivedQuantity)).toBe(18);

    expect(line.discrepancy?.status).toBe('OPEN');

    expect(
      Number(line.discrepancy?.quantityDifference),
    ).toBe(2);

    expect(line.discrepancy?.raisedById)
      .toBe(receiver.userId);

    expect(line.discrepancy?.reason)
      .toBe('Stock missing during transport');

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 68,
      inTransit: 2,
    });
  });

  // TEST 3
  it('records zero receipt without zero-quantity movements', async () => {
    const transfer = await dispatchTransfer(
      sender,
      validDispatch(),
    );

    const result = await receiveTransfer(
      receiver,
      transfer.id,
      partialReceipt(transfer, 0),
    );

    expect(result.status).toBe('RECEIVED');

    expect(
      Number(result.lines[0].receivedQuantity),
    ).toBe(0);

    expect(
      Number(
        result.lines[0].discrepancy?.quantityDifference,
      ),
    ).toBe(20);

    expect(result.lines[0].discrepancy?.status)
      .toBe('OPEN');

    expect(
      await prisma.movement.count({
        where: {
          transferId: transfer.id,
          type: MovementType.TRANSFER_IN,
        },
      }),
    ).toBe(0);

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 50,
      inTransit: 20,
    });
  });

  // TEST 4
  it('receives multiple items atomically', async () => {
    const { transfer, cement } =
      await dispatchMultiple();

    const result = await receiveTransfer(
      receiver,
      transfer.id,
      validReceipt(transfer),
    );

    expect(result.status).toBe('RECEIVED');
    expect(result.lines).toHaveLength(2);

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 70,
      inTransit: 0,
    });

    expect(await stock(cement.id)).toEqual({
      yard: 20,
      showroom: 10,
      inTransit: 0,
    });

    expect(
      await prisma.movement.count({
        where: { transferId: transfer.id },
      }),
    ).toBe(8);
  });

  // TEST 5
  it('records the receiver and receiving timestamp', async () => {
    const transfer = await dispatchTransfer(
      sender,
      validDispatch(),
    );

    const result = await receiveTransfer(
      receiver,
      transfer.id,
      validReceipt(transfer),
    );

    expect(result.receivedById).toBe(receiver.userId);
    expect(result.receivedAt).toBeInstanceOf(Date);
    expect(result.dispatchedById).toBe(sender.userId);

    const movements = await prisma.movement.findMany({
      where: {
        transferId: transfer.id,
        type: MovementType.TRANSFER_IN,
      },
    });

    expect(movements).toHaveLength(2);

    expect(
      movements.every(
        (m) => m.actorId === receiver.userId,
      ),
    ).toBe(true);

    expect(
      Number(
        movements.find(
          (m) => m.siteId === a.transitSiteId,
        )?.quantityBase,
      ),
    ).toBe(-20);

    expect(
      Number(
        movements.find(
          (m) => m.siteId === showroomId,
        )?.quantityBase,
      ),
    ).toBe(20);
  });

  // TEST 6
  it('preserves original dispatch quantities and movements', async () => {
    const transfer = await dispatchTransfer(
      sender,
      validDispatch(),
    );

    const before = await prisma.movement.findMany({
      where: {
        transferId: transfer.id,
        type: MovementType.TRANSFER_OUT,
      },
      orderBy: { id: 'asc' },
    });

    const result = await receiveTransfer(
      receiver,
      transfer.id,
      partialReceipt(transfer, 18),
    );

    expect(
      Number(result.lines[0].dispatchedQuantity),
    ).toBe(20);

    expect(
      Number(result.lines[0].enteredQuantity),
    ).toBe(20);

    expect(result.dispatchedAt)
      .toEqual(transfer.dispatchedAt);

    const after = await prisma.movement.findMany({
      where: {
        transferId: transfer.id,
        type: MovementType.TRANSFER_OUT,
      },
      orderBy: { id: 'asc' },
    });

    expect(after).toEqual(before);
  });

  // TEST 7
  it('rejects receiving a DRAFT transfer', async () => {
    const draft = await prisma.transfer.create({
      data: {
        companyId: a.companyId,
        sourceSiteId: a.siteId,
        destinationSiteId: showroomId,
        transferNumber: `DRAFT-${randomUUID()}`,
        status: 'DRAFT',
        createdById: sender.userId,
        lines: {
          create: {
            companyId: a.companyId,
            itemId: a.itemId,
            grade: StockGrade.GOOD,
            dispatchedQuantity: 20,
            enteredQuantity: 20,
            enteredUnit: 'BOX',
          },
        },
      },
      include: { lines: true },
    });

    await expect(
      receiveTransfer(
        receiver,
        draft.id,
        validReceipt(draft),
      ),
    ).rejects.toMatchObject({ status: 409 });

    expect(await stock()).toEqual({
      yard: 100,
      showroom: 50,
      inTransit: 0,
    });
  });

  // TEST 8
  it('rejects receiving the same transfer twice', async () => {
    const transfer = await dispatchTransfer(
      sender,
      validDispatch(),
    );

    const input = validReceipt(transfer);

    await receiveTransfer(
      receiver,
      transfer.id,
      input,
    );

    await expect(
      receiveTransfer(
        receiver,
        transfer.id,
        input,
      ),
    ).rejects.toMatchObject({ status: 409 });

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 70,
      inTransit: 0,
    });

    expect(
      await prisma.movement.count({
        where: { transferId: transfer.id },
      }),
    ).toBe(4);
  });

  // TEST 9
  it('rejects over-receipt', async () => {
    const transfer = await dispatchTransfer(
      sender,
      validDispatch(),
    );

    const input = validReceipt(transfer);

    input.lines[0].receivedQuantity = 21;
    input.lines[0].receivedEnteredQuantity = 21;

    await expect(
      receiveTransfer(receiver, transfer.id, input),
    ).rejects.toMatchObject({ status: 400 });

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 50,
      inTransit: 20,
    });
  });

  // TEST 10
  it('rejects an unauthorized receiver', async () => {
    const transfer = await dispatchTransfer(
      sender,
      validDispatch(),
    );

    await prisma.user.update({
      where: { id: receiver.userId },
      data: { role: UserRole.VIEWER },
    });

    await expect(
      receiveTransfer(
        { ...receiver, role: UserRole.VIEWER },
        transfer.id,
        validReceipt(transfer),
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  // TEST 11
  it('rejects a receiver without destination assignment', async () => {
    const transfer = await dispatchTransfer(
      sender,
      validDispatch(),
    );

    await prisma.userSite.deleteMany({
      where: {
        userId: receiver.userId,
        siteId: showroomId,
      },
    });

    await expect(
      receiveTransfer(
        receiver,
        transfer.id,
        validReceipt(transfer),
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  // TEST 12
  it('rejects cross-company transfer access', async () => {
    const transfer = await dispatchTransfer(
      sender,
      validDispatch(),
    );

    const b = await createTenant(
      server,
      'Company B',
      UserRole.SHOWROOM_MANAGER,
    );

    const outsider: RequestContext = {
      companyId: b.companyId,
      userId: b.userId,
      role: UserRole.SHOWROOM_MANAGER,
    };

    await expect(
      receiveTransfer(
        outsider,
        transfer.id,
        validReceipt(transfer),
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  // TEST 13
  it('rejects receipts with missing transfer lines', async () => {
    const { transfer } = await dispatchMultiple();

    const input = validReceipt(transfer);
    input.lines.pop();

    await expect(
      receiveTransfer(receiver, transfer.id, input),
    ).rejects.toMatchObject({ status: 400 });

    expect(
      await prisma.movement.count({
        where: {
          transferId: transfer.id,
          type: MovementType.TRANSFER_IN,
        },
      }),
    ).toBe(0);
  });

  // TEST 14
  it('rejects a shortfall without a discrepancy reason', async () => {
    const transfer = await dispatchTransfer(
      sender,
      validDispatch(),
    );

    const input = validReceipt(transfer);

    input.lines[0].receivedQuantity = 18;
    input.lines[0].receivedEnteredQuantity = 18;

    await expect(
      receiveTransfer(receiver, transfer.id, input),
    ).rejects.toMatchObject({ status: 400 });

    expect(
      await prisma.transferDiscrepancy.count(),
    ).toBe(0);
  });

  // TEST 15
  it('rejects mismatched receipt quantities and units', async () => {
    const transfer = await dispatchTransfer(
      sender,
      validDispatch(),
    );

    const wrongQuantity = validReceipt(transfer);

    wrongQuantity.lines[0].receivedEnteredQuantity = 10;

    await expect(
      receiveTransfer(
        receiver,
        transfer.id,
        wrongQuantity,
      ),
    ).rejects.toMatchObject({ status: 400 });

    const wrongUnit = validReceipt(transfer);

    wrongUnit.lines[0].receivedEnteredUnit = 'KG';

    await expect(
      receiveTransfer(
        receiver,
        transfer.id,
        wrongUnit,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  // TEST 16
  it('prevents concurrent double receipt', async () => {
    const transfer = await dispatchTransfer(
      sender,
      validDispatch(),
    );

    const input = validReceipt(transfer);

    const results = await Promise.allSettled([
      receiveTransfer(receiver, transfer.id, input),
      receiveTransfer(receiver, transfer.id, input),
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
      expect(result.reason)
        .toMatchObject({ status: 409 });
    }

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 70,
      inTransit: 0,
    });

    expect(
      await prisma.movement.count({
        where: { transferId: transfer.id },
      }),
    ).toBe(4);
  });

  // TEST 17
  it('rolls back receipt changes when a later line fails', async () => {
    const { transfer, cement } =
      await dispatchMultiple();

    const firstLine = transfer.lines.find(
      (line) => line.itemId === a.itemId,
    )!;

    const cementLine = transfer.lines.find(
      (line) => line.itemId === cement.id,
    )!;

    // Simulate inconsistent transit stock using the
    // internal ledger service in the test database.
    await prisma.$transaction(async (tx) => {
      await postMovements(
        tx,
        sender,
        [
          {
            itemId: cement.id,
            siteId: a.transitSiteId,
            grade: StockGrade.GOOD,
            type: MovementType.TRANSIT_LOSS,
            quantityBase: -1,
            transferId: transfer.id,
            reason: 'Test-only inconsistent balance',
          },
        ],
        { allowWorkflowTypes: true },
      );
    });

    const input: ReceiveTransferInput = {
      lines: [
        {
          transferLineId: firstLine.id,
          receivedQuantity: 18,
          receivedEnteredQuantity: 18,
          receivedEnteredUnit: 'BOX',
          discrepancyReason: 'Two boxes missing',
        },
        {
          transferLineId: cementLine.id,
          receivedQuantity: 10,
          receivedEnteredQuantity: 10,
          receivedEnteredUnit: 'BAG',
        },
      ],
    };

    const before = await prisma.movement.count();

    await expect(
      receiveTransfer(receiver, transfer.id, input),
    ).rejects.toMatchObject({ status: 409 });

    const unchanged =
      await prisma.transfer.findUniqueOrThrow({
        where: { id: transfer.id },
        include: { lines: true },
      });

    expect(unchanged.status).toBe('DISPATCHED');
    expect(unchanged.receivedById).toBeNull();

    expect(
      unchanged.lines.every(
        (line) => line.receivedQuantity === null,
      ),
    ).toBe(true);

    expect(
      await prisma.transferDiscrepancy.count(),
    ).toBe(0);

    expect(await prisma.movement.count()).toBe(before);

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 50,
      inTransit: 20,
    });

    expect(await stock(cement.id)).toEqual({
      yard: 20,
      showroom: 0,
      inTransit: 9,
    });
  });

  // TEST 18
  it('cannot consume transit stock belonging to another transfer', async () => {
    const first = await dispatchTransfer(
      sender,
      validDispatch(20),
    );

    const second = await dispatchTransfer(
      sender,
      validDispatch(30),
    );

    // Simulate missing stock from the first transfer.
    await prisma.$transaction(async (tx) => {
      await postMovements(
        tx,
        sender,
        [
          {
            itemId: a.itemId,
            siteId: a.transitSiteId,
            grade: StockGrade.GOOD,
            type: MovementType.TRANSIT_LOSS,
            quantityBase: -5,
            transferId: first.id,
            reason: 'Test-only inconsistent balance',
          },
        ],
        { allowWorkflowTypes: true },
      );
    });

    // Aggregate transit stock is sufficient (45),
    // but the first transfer owns only 15.
    await expect(
      receiveTransfer(
        receiver,
        first.id,
        validReceipt(first),
      ),
    ).rejects.toMatchObject({ status: 409 });

    expect(await stock()).toEqual({
      yard: 50,
      showroom: 50,
      inTransit: 45,
    });

    // The second transfer can still receive its own stock.
    await receiveTransfer(
      receiver,
      second.id,
      validReceipt(second),
    );

    expect(await stock()).toEqual({
      yard: 50,
      showroom: 80,
      inTransit: 15,
    });

    const unchanged =
      await prisma.transfer.findUniqueOrThrow({
        where: { id: first.id },
      });

    expect(unchanged.status).toBe('DISPATCHED');
  });
});
