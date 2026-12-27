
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
  closeDiscrepancy,
} from '../src/modules/transfers/transfers.service.js';

import {
  assertSafeTestDatabase,
  createTenant,
  resetDatabase,
  type Tenant,
} from './helpers.js';

let server: Server;
let a: Tenant;

let sender: RequestContext;
let receiver: RequestContext;
let manager: RequestContext;

let showroomId: string;

const approval = {
  closureReason: 'Confirmed stock loss after investigation',
};

// Create an active user within the test company.
async function createUser(role: UserRole): Promise<RequestContext> {
  const original = await prisma.user.findUniqueOrThrow({
    where: { id: a.userId },
  });

  const user = await prisma.user.create({
    data: {
      companyId: a.companyId,
      name: `Test ${role}`,
      email: `${randomUUID()}@example.test`,
      passwordHash: original.passwordHash,
      role,
      active: true,
    },
  });

  return {
    companyId: a.companyId,
    userId: user.id,
    role,
  };
}

// Dispatch tile stock.
async function dispatchBoxes(quantity = 20) {
  return dispatchTransfer(sender, {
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
  });
}

// Create a real discrepancy through dispatch and receipt.
async function openDiscrepancy() {
  const transfer = await dispatchBoxes();

  const received = await receiveTransfer(
    receiver,
    transfer.id,
    {
      lines: [
        {
          transferLineId: transfer.lines[0].id,
          receivedQuantity: 18,
          receivedEnteredQuantity: 18,
          receivedEnteredUnit: 'BOX',
          discrepancyReason: 'Two boxes missing',
        },
      ],
    },
  );

  const discrepancy = received.lines[0].discrepancy!;

  expect(discrepancy.status).toBe('OPEN');

  return {
    transfer,
    received,
    discrepancy,
  };
}

// Retrieve current stock balances.
async function stock() {
  const result = await getStock(sender, a.itemId);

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

// Count approved loss movements for a transfer.
async function lossCount(transferId: string) {
  return prisma.movement.count({
    where: {
      companyId: a.companyId,
      transferId,
      type: MovementType.TRANSIT_LOSS,
    },
  });
}

// Verify a failed closure has not changed the discrepancy.
async function expectOpen(discrepancyId: string) {
  const result =
    await prisma.transferDiscrepancy.findUniqueOrThrow({
      where: { id: discrepancyId },
    });

  expect(result.status).toBe('OPEN');
  expect(result.closedById).toBeNull();
  expect(result.closedAt).toBeNull();
  expect(result.closureReason).toBeNull();
  expect(result.lossMovementId).toBeNull();
}

// Deliberately simulate an inconsistent transit balance.
// This helper is for the isolated test database only.
async function simulateTransitLoss(
  transferId: string,
  quantity = 1,
) {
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
          quantityBase: -quantity,
          transferId,
          reason: 'Test-only inconsistent balance',
        },
      ],
      { allowWorkflowTypes: true },
    );
  });
}

// Create a steel transfer between two yards.
async function openSteelDiscrepancy(
  receivedWeight: number,
  supervisorNote?: string,
) {
  const destination = await prisma.site.create({
    data: {
      companyId: a.companyId,
      name: 'Second test yard',
      type: SiteType.YARD,
    },
  });

  const yardReceiver = await createUser(
    UserRole.YARD_SUPERVISOR,
  );

  await prisma.userSite.create({
    data: {
      userId: yardReceiver.userId,
      siteId: destination.id,
    },
  });

  const steel = await prisma.item.create({
    data: {
      companyId: a.companyId,
      code: 'STEEL-TEST',
      name: 'Test steel bars',
      category: 'Steel',
      baseUnit: 'KG',
      yardOnlyTransfer: true,
      isSteel: true,
      standardLengthM: 10,
      kgPerMetre: 1,
    },
  });

  await createMovement(sender, {
    itemId: steel.id,
    siteId: a.siteId,
    type: MovementType.OPENING,
    grade: StockGrade.GOOD,
    quantityBase: 2000,
    pieces: 200,
    weightKg: 2000,
  });

  const transfer = await dispatchTransfer(sender, {
    sourceSiteId: a.siteId,
    destinationSiteId: destination.id,
    lines: [
      {
        itemId: steel.id,
        grade: StockGrade.GOOD,
        quantityBase: 1000,
        enteredQuantity: 1000,
        enteredUnit: 'KG',
        pieces: 100,
        weightKg: 1000,
      },
    ],
  });

  const received = await receiveTransfer(
    yardReceiver,
    transfer.id,
    {
      lines: [
        {
          transferLineId: transfer.lines[0].id,
          receivedQuantity: receivedWeight,
          receivedEnteredQuantity: receivedWeight,
          receivedEnteredUnit: 'KG',
          receivedPieces: 100,
          receivedWeightKg: receivedWeight,
          discrepancyReason: 'Measured steel weight shortfall',
          supervisorNote,
        },
      ],
    },
  );

  return {
    transfer,
    steel,
    destination,
    discrepancy: received.lines[0].discrepancy!,
  };
}

describe('Transfers discrepancy closure service', () => {
  beforeAll(() => {
    // Tests truncate database tables.
    // Never run against staging or production.
    assertSafeTestDatabase();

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

    receiver = await createUser(
      UserRole.SHOWROOM_MANAGER,
    );

    manager = await createUser(
      UserRole.GENERAL_MANAGER,
    );

    await prisma.userSite.create({
      data: {
        userId: receiver.userId,
        siteId: showroomId,
      },
    });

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

  it('supports alternate units through dispatch, receipt and loss closure', async () => {
    await prisma.itemUnit.createMany({
      data: [
        {
          companyId: a.companyId,
          itemId: a.itemId,
          unit: 'PACK',
          factorToBase: 5,
        },
        {
          companyId: a.companyId,
          itemId: a.itemId,
          unit: 'CASE',
          factorToBase: 10,
        },
      ],
    });

    const transfer = await dispatchTransfer(sender, {
      sourceSiteId: a.siteId,
      destinationSiteId: showroomId,
      lines: [{
        itemId: a.itemId,
        grade: StockGrade.GOOD,
        quantityBase: 20,
        enteredQuantity: 4,
        enteredUnit: 'PACK',
      }],
    });

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 50,
      inTransit: 20,
    });

    const received = await receiveTransfer(
      receiver,
      transfer.id,
      {
        lines: [{
          transferLineId: transfer.lines[0].id,
          receivedQuantity: 15,
          receivedEnteredQuantity: 1.5,
          receivedEnteredUnit: 'CASE',
          discrepancyReason: 'Five boxes missing',
        }],
      },
    );

    const discrepancy = received.lines[0].discrepancy!;

    expect(Number(discrepancy.quantityDifference)).toBe(5);

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 65,
      inTransit: 5,
    });

    const result = await closeDiscrepancy(
      manager,
      discrepancy.id,
      approval,
    );

    expect(result.status).toBe('CLOSED');

    const movement = await prisma.movement.findUniqueOrThrow({
      where: { id: result.lossMovementId! },
    });

    expect(Number(movement.quantityBase)).toBe(-5);
    expect(Number(movement.enteredQuantity)).toBe(-5);
    expect(movement.enteredUnit).toBe('BOX');

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 65,
      inTransit: 0,
    });
  });

  // TEST 1
  it('allows the General Manager to close an open discrepancy', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    const result = await closeDiscrepancy(
      manager,
      discrepancy.id,
      approval,
    );

    expect(result.status).toBe('CLOSED');
    expect(result.id).toBe(discrepancy.id);
    expect(result.companyId).toBe(a.companyId);
    expect(Number(result.quantityDifference)).toBe(2);
    expect(result.lossMovementId).not.toBeNull();

    expect(await lossCount(transfer.id)).toBe(1);
  });

  // TEST 2
  it('removes only the confirmed loss from transit stock', async () => {
    const { discrepancy } = await openDiscrepancy();

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 68,
      inTransit: 2,
    });

    await closeDiscrepancy(
      manager,
      discrepancy.id,
      approval,
    );

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 68,
      inTransit: 0,
    });
  });

  // TEST 3
  it('records a separate immutable transit loss movement', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    const result = await closeDiscrepancy(
      manager,
      discrepancy.id,
      approval,
    );

    const movement =
      await prisma.movement.findUniqueOrThrow({
        where: { id: result.lossMovementId! },
      });

    expect(movement.companyId).toBe(a.companyId);
    expect(movement.transferId).toBe(transfer.id);
    expect(movement.itemId).toBe(a.itemId);
    expect(movement.siteId).toBe(a.transitSiteId);
    expect(movement.grade).toBe(StockGrade.GOOD);
    expect(movement.type).toBe(MovementType.TRANSIT_LOSS);
    expect(Number(movement.quantityBase)).toBe(-2);
    expect(Number(movement.enteredQuantity)).toBe(-2);
    expect(movement.enteredUnit).toBe('BOX');
    expect(movement.actorId).toBe(manager.userId);
    expect(movement.reason).toBe(approval.closureReason);
    expect(movement.reference).toBe(transfer.transferNumber);

    await expect(
      prisma.movement.update({
        where: { id: movement.id },
        data: { reason: 'Attempted history edit' },
      }),
    ).rejects.toThrow();
  });

  // TEST 4
  it('records the approver timestamp and closure reason', async () => {
    const { discrepancy } = await openDiscrepancy();

    const result = await closeDiscrepancy(
      manager,
      discrepancy.id,
      approval,
    );

    expect(result.closedById).toBe(manager.userId);
    expect(result.closedAt).toBeInstanceOf(Date);
    expect(result.closureReason).toBe(approval.closureReason);

    expect(result.raisedById).toBe(receiver.userId);
    expect(result.raisedAt).toEqual(discrepancy.raisedAt);
    expect(result.reason).toBe(discrepancy.reason);
  });

  // TEST 5
  it('preserves original dispatch and receipt quantities', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    const before = await prisma.transfer.findUniqueOrThrow({
      where: { id: transfer.id },
      include: { lines: true },
    });

    await closeDiscrepancy(
      manager,
      discrepancy.id,
      approval,
    );

    const after = await prisma.transfer.findUniqueOrThrow({
      where: { id: transfer.id },
      include: { lines: true },
    });

    expect(after).toEqual(before);
    expect(after.status).toBe('RECEIVED');
    expect(Number(after.lines[0].dispatchedQuantity)).toBe(20);
    expect(Number(after.lines[0].receivedQuantity)).toBe(18);
  });

  // TEST 6
  it('preserves all original ledger movements', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    const where = {
      transferId: transfer.id,
      type: {
        not: MovementType.TRANSIT_LOSS,
      },
    };

    const before = await prisma.movement.findMany({
      where,
      orderBy: { id: 'asc' },
    });

    await closeDiscrepancy(
      manager,
      discrepancy.id,
      approval,
    );

    const after = await prisma.movement.findMany({
      where,
      orderBy: { id: 'asc' },
    });

    expect(before).toHaveLength(4);
    expect(after).toEqual(before);

    expect(
      await prisma.movement.count({
        where: { transferId: transfer.id },
      }),
    ).toBe(5);
  });

  // TEST 7
  it('rejects closing the same discrepancy twice', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    await closeDiscrepancy(
      manager,
      discrepancy.id,
      approval,
    );

    await expect(
      closeDiscrepancy(
        manager,
        discrepancy.id,
        approval,
      ),
    ).rejects.toMatchObject({ status: 409 });

    expect(await lossCount(transfer.id)).toBe(1);

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 68,
      inTransit: 0,
    });
  });

  // TEST 8
  it('rejects closure by a yard supervisor', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    await expect(
      closeDiscrepancy(
        sender,
        discrepancy.id,
        approval,
      ),
    ).rejects.toMatchObject({ status: 403 });

    await expectOpen(discrepancy.id);
    expect(await lossCount(transfer.id)).toBe(0);
  });

  // TEST 9
  it('rejects closure by an administrator', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    const admin = await createUser(UserRole.ADMIN);

    await expect(
      closeDiscrepancy(
        admin,
        discrepancy.id,
        approval,
      ),
    ).rejects.toMatchObject({ status: 403 });

    await expectOpen(discrepancy.id);
    expect(await lossCount(transfer.id)).toBe(0);
  });

  // TEST 10
  it('rejects closure by an inactive General Manager', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    await prisma.user.update({
      where: { id: manager.userId },
      data: { active: false },
    });

    await expect(
      closeDiscrepancy(
        manager,
        discrepancy.id,
        approval,
      ),
    ).rejects.toMatchObject({ status: 403 });

    await expectOpen(discrepancy.id);
    expect(await lossCount(transfer.id)).toBe(0);
  });

  // TEST 11
  it('rejects a forged General Manager request context', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    const forged: RequestContext = {
      ...sender,
      role: UserRole.GENERAL_MANAGER,
    };

    await expect(
      closeDiscrepancy(
        forged,
        discrepancy.id,
        approval,
      ),
    ).rejects.toMatchObject({ status: 403 });

    await expectOpen(discrepancy.id);
    expect(await lossCount(transfer.id)).toBe(0);
  });

  // TEST 12
  it('rejects cross-company discrepancy access', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    const b = await createTenant(
      server,
      'Company B',
      UserRole.GENERAL_MANAGER,
    );

    const outsider: RequestContext = {
      companyId: b.companyId,
      userId: b.userId,
      role: UserRole.GENERAL_MANAGER,
    };

    await expect(
      closeDiscrepancy(
        outsider,
        discrepancy.id,
        approval,
      ),
    ).rejects.toMatchObject({ status: 404 });

    await expectOpen(discrepancy.id);
    expect(await lossCount(transfer.id)).toBe(0);
  });

  // TEST 13
  it('rejects a nonexistent discrepancy', async () => {
    await expect(
      closeDiscrepancy(
        manager,
        randomUUID(),
        approval,
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  // TEST 14
  it('rejects an empty closure reason', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    await expect(
      closeDiscrepancy(
        manager,
        discrepancy.id,
        { closureReason: '   ' },
      ),
    ).rejects.toMatchObject({
      name: 'ZodError',
    });

    await expectOpen(discrepancy.id);
    expect(await lossCount(transfer.id)).toBe(0);
  });

  // TEST 15
  it('prevents concurrent duplicate closure', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    const results = await Promise.allSettled([
      closeDiscrepancy(
        manager,
        discrepancy.id,
        approval,
      ),
      closeDiscrepancy(
        manager,
        discrepancy.id,
        approval,
      ),
    ]);

    const successful = results.filter(
      (result) => result.status === 'fulfilled',
    );

    const failed = results.filter(
      (result) => result.status === 'rejected',
    );

    expect(successful).toHaveLength(1);
    expect(failed).toHaveLength(1);

    for (const result of failed) {
      expect(result.reason)
        .toMatchObject({ status: 409 });
    }

    expect(await lossCount(transfer.id)).toBe(1);

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 68,
      inTransit: 0,
    });
  });

  // TEST 16
  it('rejects closure when the transit balance is inconsistent', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    await simulateTransitLoss(transfer.id);

    const before = await prisma.movement.count();

    await expect(
      closeDiscrepancy(
        manager,
        discrepancy.id,
        approval,
      ),
    ).rejects.toMatchObject({ status: 409 });

    await expectOpen(discrepancy.id);

    expect(await prisma.movement.count()).toBe(before);

    expect(await stock()).toEqual({
      yard: 80,
      showroom: 68,
      inTransit: 1,
    });
  });

  // TEST 17
  it('cannot consume transit stock belonging to another transfer', async () => {
    const { discrepancy, transfer } =
      await openDiscrepancy();

    const second = await dispatchBoxes(30);

    await simulateTransitLoss(transfer.id);

    // Aggregate transit stock is 31 boxes,
    // but the first transfer owns only one.
    expect(await stock()).toEqual({
      yard: 50,
      showroom: 68,
      inTransit: 31,
    });

    const before = await prisma.movement.count();

    await expect(
      closeDiscrepancy(
        manager,
        discrepancy.id,
        approval,
      ),
    ).rejects.toMatchObject({ status: 409 });

    await expectOpen(discrepancy.id);

    expect(await prisma.movement.count()).toBe(before);

    await receiveTransfer(receiver, second.id, {
      lines: [
        {
          transferLineId: second.lines[0].id,
          receivedQuantity: 30,
          receivedEnteredQuantity: 30,
          receivedEnteredUnit: 'BOX',
        },
      ],
    });

    expect(await stock()).toEqual({
      yard: 50,
      showroom: 98,
      inTransit: 1,
    });
  });

  // TEST 18
  it('allows a steel weight difference of exactly 0.5 percent without a note', async () => {
    const { discrepancy, transfer, steel } =
      await openSteelDiscrepancy(995);

    expect(Number(discrepancy.weightDifferenceKg)).toBe(5);
    expect(discrepancy.supervisorNote).toBeNull();

    const result = await closeDiscrepancy(
      manager,
      discrepancy.id,
      approval,
    );

    expect(result.status).toBe('CLOSED');
    expect(await lossCount(transfer.id)).toBe(1);

    const movement =
      await prisma.movement.findUniqueOrThrow({
        where: { id: result.lossMovementId! },
      });

    expect(Number(movement.quantityBase)).toBe(-5);
    expect(Number(movement.weightKg)).toBe(-5);
    expect(movement.pieces).toBe(0);

    const balance = await getStock(sender, steel.id);
    expect(balance.inTransit).toBe(0);
  });

  // TEST 19
  it('blocks a steel weight difference above 0.5 percent without a note', async () => {
    const { discrepancy, transfer, steel } =
      await openSteelDiscrepancy(994);

    await expect(
      closeDiscrepancy(
        manager,
        discrepancy.id,
        approval,
      ),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('supervisor note'),
    });

    await expectOpen(discrepancy.id);
    expect(await lossCount(transfer.id)).toBe(0);

    const balance = await getStock(sender, steel.id);
    expect(balance.inTransit).toBe(6);
  });

  // TEST 20
  it('allows a steel weight difference above 0.5 percent with a note', async () => {
    const note =
      'Yard supervisor verified the weighbridge difference';

    const { discrepancy, transfer, steel } =
      await openSteelDiscrepancy(990, note);

    const result = await closeDiscrepancy(
      manager,
      discrepancy.id,
      approval,
    );

    expect(result.status).toBe('CLOSED');
    expect(result.supervisorNote).toBe(note);
    expect(Number(result.weightDifferenceKg)).toBe(10);
    expect(await lossCount(transfer.id)).toBe(1);

    const movement =
      await prisma.movement.findUniqueOrThrow({
        where: { id: result.lossMovementId! },
      });

    expect(Number(movement.quantityBase)).toBe(-10);
    expect(Number(movement.weightKg)).toBe(-10);
    expect(movement.pieces).toBe(0);
    expect(movement.actorId).toBe(manager.userId);

    const balance = await getStock(sender, steel.id);
    expect(balance.inTransit).toBe(0);
  });
});
