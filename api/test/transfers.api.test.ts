
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';

import {
  MovementType,
  SiteType,
  StockGrade,
  UserRole,
  TransferStatus,
} from '@prisma/client';

import request from 'supertest';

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

import { createMovement } from
  '../src/modules/ledger/ledger.service.js';

import {
  createTenant,
  resetDatabase,
  TEST_PASSWORD,
  type Tenant,
} from './helpers.js';

let server: Server;
let a: Tenant;

let showroomId: string;

let receiverHeaders: Record<string, string>;
let managerHeaders: Record<string, string>;

async function createTestUser(
  role: UserRole,
  siteId?: string,
) {
  const sender = await prisma.user.findUniqueOrThrow({
    where: {
      id: a.userId,
    },
  });

  const user = await prisma.user.create({
    data: {
      companyId: a.companyId,
      name: `Test ${role}`,
      email: `${randomUUID()}@stockroom.test`,
      passwordHash: sender.passwordHash,
      role,

      ...(siteId
        ? {
            sites: {
              create: { siteId },
            },
          }
        : {}),
    },
  });

  const login = await request(server)
    .post('/api/v1/auth/login')
    .send({
      email: user.email,
      password: TEST_PASSWORD,
    });

  expect(login.status).toBe(200);

  return {
    Authorization: `Bearer ${login.body.token}`,
  };
}

function dispatchBody(quantity = 20) {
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

async function dispatch(quantity = 20) {
  const res = await request(server)
    .post('/api/v1/transfers')
    .set(a.headers)
    .send(dispatchBody(quantity));

  expect(res.status).toBe(201);

  return res.body;
}

function receiptBody(
  transfer: {
    lines: Array<{ id: string }>;
  },
  quantity = 20,
) {
  return {
    lines: [
      {
        transferLineId: transfer.lines[0].id,
        receivedQuantity: quantity,
        receivedEnteredQuantity: quantity,
        receivedEnteredUnit: 'BOX',

        ...(quantity < 20
          ? {
              discrepancyReason:
                'Stock missing during transportation',
            }
          : {}),
      },
    ],
  };
}

async function receive(
  transfer: {
    id: string;
    lines: Array<{ id: string }>;
  },
  quantity = 20,
) {
  return request(server)
    .post(`/api/v1/transfers/${transfer.id}/receive`)
    .set(receiverHeaders)
    .send(receiptBody(transfer, quantity));
}

async function detail(transferId: string) {
  return request(server)
    .get(`/api/v1/transfers/${transferId}`)
    .set(a.headers);
}

async function stock() {
  const res = await request(server)
    .get('/api/v1/stock')
    .query({ productId: a.itemId })
    .set(a.headers);

  expect(res.status).toBe(200);

  return res.body;
}

beforeAll(() => {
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

  const showroom = await prisma.site.create({
    data: {
      companyId: a.companyId,
      name: 'Company A showroom',
      type: SiteType.SHOWROOM,
    },
  });

  showroomId = showroom.id;

  receiverHeaders = await createTestUser(
    UserRole.SHOWROOM_MANAGER,
    showroomId,
  );

  managerHeaders = await createTestUser(
    UserRole.GENERAL_MANAGER,
  );

  const sender = {
    companyId: a.companyId,
    userId: a.userId,
    role: UserRole.YARD_SUPERVISOR,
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
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  await prisma.$disconnect();
  await redis.quit();
});

describe('Transfers HTTP API', () => {
  it('dispatches stock and exposes the transit balance', async () => {
    const transfer = await dispatch();

    expect(transfer.status).toBe('DISPATCHED');

    const res = await detail(transfer.id);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('DISPATCHED');

    expect(res.body.lines[0]).toMatchObject({
      dispatchedQuantity: '20.000',
      receivedQuantity: null,
      inTransitQuantity: '20.000',
      travellingQuantity: '20.000',
      unresolvedQuantity: '0.000',
      transitBalanceConsistent: true,
    });

    const inventory = await stock();

    expect(inventory.inTransit).toBe(20);

    expect(
      inventory.sites.find(
        (site: { siteId: string }) =>
          site.siteId === a.siteId,
      ).good,
    ).toBe(80);

    expect(
      inventory.sites.find(
        (site: { siteId: string }) =>
          site.siteId === showroomId,
      ).good,
    ).toBe(50);
  });

  it('receives stock and removes it from transit', async () => {
    const transfer = await dispatch();

    const received = await receive(transfer);

    expect(received.status).toBe(200);
    expect(received.body.status).toBe('RECEIVED');

    const res = await detail(transfer.id);

    expect(res.status).toBe(200);

    expect(res.body.lines[0]).toMatchObject({
      dispatchedQuantity: '20.000',
      receivedQuantity: '20.000',
      inTransitQuantity: '0.000',
      travellingQuantity: '0.000',
      unresolvedQuantity: '0.000',
      transitBalanceConsistent: true,
    });

    const inventory = await stock();

    expect(inventory.inTransit).toBe(0);

    expect(
      inventory.sites.find(
        (site: { siteId: string }) =>
          site.siteId === a.siteId,
      ).good,
    ).toBe(80);

    expect(
      inventory.sites.find(
        (site: { siteId: string }) =>
          site.siteId === showroomId,
      ).good,
    ).toBe(70);
  });

  it('rejects receipt of a transfer never dispatched', async () => {
    const draft = await prisma.transfer.create({
      data: {
        companyId: a.companyId,
        transferNumber: `DRAFT-${randomUUID()}`,
        sourceSiteId: a.siteId,
        destinationSiteId: showroomId,
        createdById: a.userId,
        status: TransferStatus.DRAFT,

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

      include: {
        lines: true,
      },
    });

    const res = await receive(draft);

    expect(res.status).toBe(409);

    const inventory = await stock();

    expect(inventory.inTransit).toBe(0);
  });

  it('rejects receiving the same transfer twice', async () => {
    const transfer = await dispatch();

    expect((await receive(transfer)).status).toBe(200);

    expect((await receive(transfer)).status).toBe(409);

    const inventory = await stock();

    expect(inventory.inTransit).toBe(0);

    expect(
      inventory.sites.find(
        (site: { siteId: string }) =>
          site.siteId === showroomId,
      ).good,
    ).toBe(70);
  });

  it('keeps a partial receipt visible as a discrepancy', async () => {
    const transfer = await dispatch();

    expect((await receive(transfer, 18)).status).toBe(200);

    const res = await detail(transfer.id);

    expect(res.status).toBe(200);
    expect(res.body.hasOpenDiscrepancy).toBe(true);

    expect(res.body.lines[0]).toMatchObject({
      dispatchedQuantity: '20.000',
      receivedQuantity: '18.000',
      inTransitQuantity: '2.000',
      travellingQuantity: '0.000',
      unresolvedQuantity: '2.000',
      transitBalanceConsistent: true,
    });

    const discrepancies = await request(server)
      .get('/api/v1/transfers/discrepancies')
      .query({ status: 'OPEN' })
      .set(managerHeaders);

    expect(discrepancies.status).toBe(200);
    expect(discrepancies.body.pagination.total).toBe(1);

    expect(discrepancies.body.data[0]).toMatchObject({
      status: 'OPEN',
      quantityDifference: '2.000',
    });
  });

  it('allows only the GM to close a discrepancy', async () => {
    const transfer = await dispatch();

    expect((await receive(transfer, 18)).status).toBe(200);

    const before = await detail(transfer.id);

    expect(before.status).toBe(200);

    const discrepancyId =
      before.body.lines[0].discrepancy.id;

    const path =
      `/api/v1/transfers/discrepancies/${discrepancyId}/close`;

    const body = {
      closureReason: 'Confirmed stock loss',
    };

    const denied = await request(server)
      .post(path)
      .set(receiverHeaders)
      .send(body);

    expect(denied.status).toBe(403);

    const approved = await request(server)
      .post(path)
      .set(managerHeaders)
      .send(body);

    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('CLOSED');

    const after = await detail(transfer.id);

    expect(after.status).toBe(200);
    expect(after.body.hasOpenDiscrepancy).toBe(false);

    expect(after.body.lines[0]).toMatchObject({
      dispatchedQuantity: '20.000',
      receivedQuantity: '18.000',
      inTransitQuantity: '0.000',
      unresolvedQuantity: '0.000',
      confirmedLossQuantity: '2.000',
      transitBalanceConsistent: true,
    });

    const losses = await prisma.movement.count({
      where: {
        companyId: a.companyId,
        transferId: transfer.id,
        type: MovementType.TRANSIT_LOSS,
      },
    });

    expect(losses).toBe(1);
  });
});

describe('Transfers API security and retrieval', () => {
  it('rejects unauthenticated retrieval requests', async () => {
    const transfer = await dispatch();

    const paths = [
      '/api/v1/transfers',
      `/api/v1/transfers/${transfer.id}`,
      '/api/v1/transfers/discrepancies',
    ];

    for (const path of paths) {
      const res = await request(server).get(path);

      expect(res.status).toBe(401);
    }
  });

  it('hides transfer details from another company', async () => {
    const transfer = await dispatch();

    const b = await createTenant(
      server,
      'Company B',
      UserRole.GENERAL_MANAGER,
    );

    const res = await request(server)
      .get(`/api/v1/transfers/${transfer.id}`)
      .set(b.headers);

    expect(res.status).toBe(404);
  });

  it('isolates transfer and discrepancy lists by company', async () => {
    const transfer = await dispatch();

    expect((await receive(transfer, 18)).status).toBe(200);

    const b = await createTenant(
      server,
      'Company B',
      UserRole.GENERAL_MANAGER,
    );

    const paths = [
      '/api/v1/transfers',
      '/api/v1/transfers/discrepancies',
    ];

    for (const path of paths) {
      const own = await request(server)
        .get(path)
        .set(a.headers);

      expect(own.status).toBe(200);
      expect(own.body.pagination.total).toBe(1);

      const other = await request(server)
        .get(path)
        .set(b.headers);

      expect(other.status).toBe(200);
      expect(other.body.data).toEqual([]);
      expect(other.body.pagination.total).toBe(0);
    }
  });

  it('rejects invalid query filters', async () => {
    const invalidQueries = [
      { status: 'INVALID' },
      { limit: '0' },
      { limit: '101' },
      { limit: 'abc' },
      { offset: '-1' },
      { itemId: 'invalid-uuid' },
      { unknownFilter: 'test' },
    ];

    for (const query of invalidQueries) {
      const res = await request(server)
        .get('/api/v1/transfers')
        .query(query)
        .set(a.headers);

      expect(res.status).toBe(400);
    }

    const discrepancy = await request(server)
      .get('/api/v1/transfers/discrepancies')
      .query({ status: 'INVALID' })
      .set(a.headers);

    expect(discrepancy.status).toBe(400);
  });

  it('supports transfer status and location filters', async () => {
    const first = await dispatch();
    const second = await dispatch();

    expect((await receive(first)).status).toBe(200);

    const res = await request(server)
      .get('/api/v1/transfers')
      .query({
        status: 'DISPATCHED',
        sourceSiteId: a.siteId,
        destinationSiteId: showroomId,
        itemId: a.itemId,
      })
      .set(a.headers);

    expect(res.status).toBe(200);
    expect(res.body.pagination.total).toBe(1);
    expect(res.body.data[0].id).toBe(second.id);
  });

  it('supports pagination without duplicate records', async () => {
    await dispatch();
    await dispatch();
    await dispatch();

    const first = await request(server)
      .get('/api/v1/transfers')
      .query({ limit: 2, offset: 0 })
      .set(a.headers);

    expect(first.status).toBe(200);
    expect(first.body.data).toHaveLength(2);

    expect(first.body.pagination).toMatchObject({
      total: 3,
      limit: 2,
      offset: 0,
      hasMore: true,
    });

    const second = await request(server)
      .get('/api/v1/transfers')
      .query({ limit: 2, offset: 2 })
      .set(a.headers);

    expect(second.status).toBe(200);
    expect(second.body.data).toHaveLength(1);
    expect(second.body.pagination.hasMore).toBe(false);

    const ids = [
      ...first.body.data,
      ...second.body.data,
    ].map((record) => record.id);

    expect(new Set(ids).size).toBe(3);
  });

  it('returns 404 for invalid and missing transfer IDs', async () => {
    expect((await detail('invalid-id')).status).toBe(404);

    expect((await detail(randomUUID())).status).toBe(404);
  });

  it('does not expose sensitive user information', async () => {
    const transfer = await dispatch();

    expect((await receive(transfer, 18)).status).toBe(200);

    const paths = [
      '/api/v1/transfers',
      `/api/v1/transfers/${transfer.id}`,
      '/api/v1/transfers/discrepancies',
    ];

    for (const path of paths) {
      const res = await request(server)
        .get(path)
        .set(a.headers);

      expect(res.status).toBe(200);

      const serialized = JSON.stringify(res.body);

      expect(serialized).not.toContain('passwordHash');
      expect(serialized).not.toContain('"password"');
      expect(serialized).not.toContain('"email"');
      expect(serialized).not.toContain('"token"');
    }
  });

  it('does not modify stock during retrieval', async () => {
    const transfer = await dispatch();

    const before = await prisma.movement.count({
      where: { companyId: a.companyId },
    });

    expect((await detail(transfer.id)).status).toBe(200);

    const res = await request(server)
      .get('/api/v1/transfers')
      .set(a.headers);

    expect(res.status).toBe(200);

    const after = await prisma.movement.count({
      where: { companyId: a.companyId },
    });

    expect(after).toBe(before);
    expect((await stock()).inTransit).toBe(20);
  });
});
