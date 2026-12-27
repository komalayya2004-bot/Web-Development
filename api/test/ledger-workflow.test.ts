import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { MovementType, SiteType, UserRole } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';
import type { RequestContext } from '../src/modules/auth/request-context.js';
import type { CreateMovementInput } from '../src/modules/ledger/ledger.schemas.js';
import { postMovements } from '../src/modules/ledger/ledger.service.js';
import { getTransitSite } from '../src/modules/ledger/transit-site.js';
import { createTenant, resetDatabase, type Tenant } from './helpers.js';

const WORKFLOW = { allowWorkflowTypes: true };
const WORKFLOW_ONLY_ERROR = { error: 'Transfer movements must be created through the transfers workflow' };

let server: Server;
let a: Tenant;
let ctx: RequestContext;
let showroomId: string;

async function createTestTransfer(): Promise<string> {
  const transfer = await prisma.transfer.create({
    data: {
      companyId: a.companyId,
      sourceSiteId: a.siteId,
      destinationSiteId: showroomId,
      transferNumber: `TEST-${randomUUID()}`,
      status: 'DISPATCHED',
      createdById: a.userId,
      dispatchedById: a.userId,
      dispatchedAt: new Date(),
    },
  });

  return transfer.id;
}

function post(inputs: CreateMovementInput[], options?: { allowWorkflowTypes?: boolean }) {
  return prisma.$transaction((tx) => postMovements(tx, ctx, inputs, options));
}

async function stock(itemId = a.itemId) {
  const res = await request(server).get('/api/v1/stock').query({ productId: itemId }).set(a.headers);
  expect(res.status).toBe(200);
  const site = (id: string) => res.body.sites.find((s: { siteId: string }) => s.siteId === id);
  return { body: res.body, yard: site(a.siteId), showroom: site(showroomId), inTransit: res.body.inTransit };
}

/** Dispatch: -qty at the yard and +qty at the TRANSIT site, as one unit. */
function dispatch(qty: number, transferId: string) {
  return post(
    [
      { itemId: a.itemId, siteId: a.siteId, type: MovementType.TRANSFER_OUT, quantityBase: -qty, transferId },
      { itemId: a.itemId, siteId: a.transitSiteId, type: MovementType.TRANSFER_OUT, quantityBase: qty, transferId },
    ],
    WORKFLOW,
  );
}

describe('ledger: shared pieces for transfers', () => {
  beforeAll(async () => {
    server = createApp().listen(0);
  });

  beforeEach(async () => {
    await resetDatabase();
    a = await createTenant(server, 'Company A');
    ctx = { companyId: a.companyId, userId: a.userId, role: UserRole.ADMIN };
    showroomId = (
      await prisma.site.create({ data: { companyId: a.companyId, name: 'Company A showroom', type: SiteType.SHOWROOM } })
    ).id;
    await post([{ itemId: a.itemId, siteId: a.siteId, type: MovementType.OPENING, quantityBase: 50 }]);
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
  });

  it('posts a dispatch atomically: the yard goes down by 10 and inTransit shows 10', async () => {
    const transferId = await createTestTransfer();

    const created = await dispatch(10, transferId);

    expect(created).toHaveLength(2);
    expect(created.every((m) => m.transferId === transferId && m.actorId === a.userId)).toBe(true);
    const s = await stock();
    expect(s.yard.good).toBe(40);
    expect(s.inTransit).toBe(10);
  });

  it('receives 8 and books a transit loss of 2: yard down once by 10, showroom +8, inTransit 0', async () => {
    const transferId = await createTestTransfer();
    await dispatch(10, transferId);

    await post(
      [
        { itemId: a.itemId, siteId: a.transitSiteId, type: MovementType.TRANSFER_IN, quantityBase: -8, transferId },
        { itemId: a.itemId, siteId: showroomId, type: MovementType.TRANSFER_IN, quantityBase: 8, transferId },
      ],
      WORKFLOW,
    );
    await post(
      [{ itemId: a.itemId, siteId: a.transitSiteId, type: MovementType.TRANSIT_LOSS, quantityBase: -2, transferId }],
      WORKFLOW,
    );

    const s = await stock();
    expect(s.yard.good).toBe(40);
    expect(s.showroom.good).toBe(8);
    expect(s.inTransit).toBe(0);
    expect(await prisma.movement.count({ where: { siteId: a.siteId, quantityBase: { lt: 0 } } })).toBe(1);
    expect(await prisma.movement.count({ where: { transferId } })).toBe(5);
  });

  it('saves none of several movements when one would go negative', async () => {
    const cement = await prisma.item.create({
      data: { companyId: a.companyId, code: 'CEM-50', name: 'Cement 50kg', baseUnit: 'BAG', yardOnlyTransfer: true },
    });
    await post([{ itemId: cement.id, siteId: a.siteId, type: MovementType.OPENING, quantityBase: 5 }]);
    const before = await prisma.movement.count();

    const attempt = post([
      { itemId: a.itemId, siteId: a.siteId, type: MovementType.ISSUE, quantityBase: -10 },
      { itemId: cement.id, siteId: a.siteId, type: MovementType.ISSUE, quantityBase: -6 },
    ]);

    await expect(attempt).rejects.toMatchObject({ status: 409, message: 'Insufficient stock', extra: { available: 5 } });
    expect(await prisma.movement.count()).toBe(before);
    expect((await stock()).yard.good).toBe(50);
  });

  it('never lets the TRANSIT site go below zero', async () => {
    const attempt = post(
      [{ itemId: a.itemId, siteId: a.transitSiteId, type: MovementType.TRANSIT_LOSS, quantityBase: -1 }],
      WORKFLOW,
    );

    await expect(attempt).rejects.toMatchObject({ status: 409, extra: { available: 0 } });
  });

  it('rejects TRANSFER_IN from postMovements without allowWorkflowTypes', async () => {
    const attempt = post([{ itemId: a.itemId, siteId: showroomId, type: MovementType.TRANSFER_IN, quantityBase: 5 }]);

    await expect(attempt).rejects.toMatchObject({ status: 400, message: WORKFLOW_ONLY_ERROR.error });
    expect(await prisma.movement.count()).toBe(1);
  });

  it('returns 400 from POST /movements for TRANSFER_OUT, TRANSIT_LOSS and the TRANSIT site', async () => {
    const bodies = [
      { siteId: a.siteId, type: 'TRANSFER_OUT', quantityBase: -1 },
      { siteId: a.transitSiteId, type: 'TRANSIT_LOSS', quantityBase: -1 },
      { siteId: a.transitSiteId, type: 'RECEIPT', quantityBase: 5 },
    ];
    for (const body of bodies) {
      const res = await request(server).post('/api/v1/movements').set(a.headers).send({ itemId: a.itemId, ...body });
      expect(res.status).toBe(400);
      expect(res.body).toEqual(WORKFLOW_ONLY_ERROR);
    }

    // A transferId cannot be sent over HTTP either.
    const tagged = await request(server)
      .post('/api/v1/movements')
      .set(a.headers)
      .send({ itemId: a.itemId, siteId: a.siteId, type: 'RECEIPT', quantityBase: 1, transferId: randomUUID() });
    expect(tagged.status).toBe(400);

    expect(await prisma.movement.count()).toBe(1);
  });

  it.each([10, 10.001])(
    'accepts verified transfer quantities within tolerance: %s',
    async (quantityBase) => {
      const transferId = await createTestTransfer();

      await prisma.itemUnit.create({
        data: {
          companyId: a.companyId,
          itemId: a.itemId,
          unit: 'PACK',
          factorToBase: 5,
        },
      });

      const [movement] = await post(
        [{
          itemId: a.itemId,
          siteId: a.transitSiteId,
          type: MovementType.TRANSFER_OUT,
          transferId,
          quantityBase,
          enteredQuantity: 2,
          enteredUnit: 'PACK',
        }],
        WORKFLOW,
      );

      expect(movement.quantityBase).toBe(quantityBase);
      expect(movement.enteredQuantity).toBe(2);
      expect(movement.enteredUnit).toBe('PACK');
    },
  );

  it('rejects verified transfer quantities outside tolerance', async () => {
    const transferId = await createTestTransfer();

    await prisma.itemUnit.create({
      data: {
        companyId: a.companyId,
        itemId: a.itemId,
        unit: 'PACK',
        factorToBase: 5,
      },
    });

    await expect(
      post(
        [{
          itemId: a.itemId,
          siteId: a.transitSiteId,
          type: MovementType.TRANSFER_OUT,
          transferId,
          quantityBase: 10.002,
          enteredQuantity: 2,
          enteredUnit: 'PACK',
        }],
        WORKFLOW,
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Verified transfer quantities do not match',
    });

    expect(
      await prisma.movement.count({ where: { transferId } }),
    ).toBe(0);
  });

  it('rejects dual quantities without workflow permission', async () => {
    const transferId = await createTestTransfer();

    await expect(
      post([{
        itemId: a.itemId,
        siteId: a.siteId,
        type: MovementType.TRANSFER_OUT,
        transferId,
        quantityBase: -10,
        enteredQuantity: -10,
        enteredUnit: 'BOX',
      }]),
    ).rejects.toThrow();

    expect(
      await prisma.movement.count({ where: { transferId } }),
    ).toBe(0);
  });

  it('rejects dual quantities through the public movements API', async () => {
    const res = await request(server)
      .post('/api/v1/movements')
      .set(a.headers)
      .send({
        itemId: a.itemId,
        siteId: a.siteId,
        type: 'RECEIPT',
        quantityBase: 10,
        enteredQuantity: 10,
        enteredUnit: 'BOX',
      });

    expect(res.status).toBe(400);
    expect(await prisma.movement.count()).toBe(1);
  });

  it('accepts measured steel weight and matching base quantity', async () => {
    const steel = await prisma.item.create({
      data: {
        companyId: a.companyId,
        code: 'TEST-STEEL',
        name: 'Test Steel Bar',
        category: 'Steel',
        baseUnit: 'KG',
        isSteel: true,
        standardLengthM: 12,
        kgPerMetre: 0.888,
      },
    });

    const transferId = await createTestTransfer();

    const [movement] = await post(
      [{
        itemId: steel.id,
        siteId: a.transitSiteId,
        type: MovementType.TRANSFER_OUT,
        transferId,
        quantityBase: 100,
        enteredQuantity: 100,
        enteredUnit: 'KG',
        weightKg: 100,
        pieces: 10,
      }],
      WORKFLOW,
    );

    expect(movement.quantityBase).toBe(100);
    expect(movement.weightKg).toBe(100);
    expect(movement.pieces).toBe(10);
  });

  it('prevents negative steel pieces during a transfer', async () => {
    const steel = await prisma.item.create({
      data: {
        companyId: a.companyId,
        code: 'TEST-STEEL',
        name: 'Test Steel Bar',
        category: 'Steel',
        baseUnit: 'KG',
        isSteel: true,
        standardLengthM: 12,
        kgPerMetre: 0.888,
      },
    });

    await post([{
      itemId: steel.id,
      siteId: a.siteId,
      type: MovementType.OPENING,
      weightKg: 200,
      pieces: 10,
    }]);

    const transferId = await createTestTransfer();

    await expect(
      post(
        [{
          itemId: steel.id,
          siteId: a.siteId,
          type: MovementType.TRANSFER_OUT,
          transferId,
          quantityBase: -100,
          enteredQuantity: -100,
          enteredUnit: 'KG',
          weightKg: -100,
          pieces: -11,
        }],
        WORKFLOW,
      ),
    ).rejects.toMatchObject({
      status: 409,
      message: 'Insufficient pieces',
    });

    expect(
      await prisma.movement.count({ where: { transferId } }),
    ).toBe(0);
  });

  it('does not list the TRANSIT site in stock "sites"', async () => {
    await dispatch(10, await createTestTransfer());

    const { body } = await stock();

    expect(body.sites.map((s: { siteName: string }) => s.siteName).sort()).toEqual(['Company A showroom', 'Company A yard']);
    expect(body.sites.some((s: { siteId: string }) => s.siteId === a.transitSiteId)).toBe(false);
    expect(Object.keys(body).sort()).toEqual(['inTransit', 'productId', 'sites']);
  });

  it('has exactly one TRANSIT site per company, and users cannot be assigned to it', async () => {
    const again = await prisma.$transaction((tx) => getTransitSite(tx, a.companyId));
    expect(again.id).toBe(a.transitSiteId);
    expect(await prisma.site.count({ where: { companyId: a.companyId, type: SiteType.TRANSIT } })).toBe(1);

    await expect(
      prisma.site.create({ data: { companyId: a.companyId, name: 'Second transit', type: SiteType.TRANSIT } }),
    ).rejects.toThrow();
    await expect(prisma.userSite.create({ data: { userId: a.userId, siteId: a.transitSiteId } })).rejects.toThrow(
      /TRANSIT site/,
    );
  });
});
