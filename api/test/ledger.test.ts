import type { Server } from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';
import { signToken } from '../src/modules/auth/auth.service.js';
import { createTenant, resetDatabase, type Tenant } from './helpers.js';

let server: Server;
let a: Tenant;
let b: Tenant;

function postMovement(t: Tenant, body: Record<string, unknown>) {
  return request(server)
    .post('/api/v1/movements')
    .set(t.headers)
    .send({ itemId: t.itemId, siteId: t.siteId, type: 'RECEIPT', ...body });
}

function getStock(t: Tenant, productId = t.itemId) {
  return request(server).get('/api/v1/stock').query({ productId }).set(t.headers);
}

async function sumOfMovements(t: Tenant, grade: 'GOOD' | 'SECONDS' | 'SCRAP' = 'GOOD') {
  const { _sum } = await prisma.movement.aggregate({
    where: { companyId: t.companyId, itemId: t.itemId, siteId: t.siteId, grade },
    _sum: { quantityBase: true },
  });
  return Number(_sum.quantityBase ?? 0);
}

describe('ledger API', () => {
  beforeAll(async () => {
    server = createApp().listen(0);
  });

  beforeEach(async () => {
    await resetDatabase();
    a = await createTenant(server, 'Company A');
    b = await createTenant(server, 'Company B');
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
  });

  it('derives stock on hand by summing movements', async () => {
    for (const [type, quantityBase] of [['OPENING', 100], ['ISSUE', -30], ['RECEIPT', 5]] as const) {
      const res = await postMovement(a, { type, quantityBase });
      expect(res.status).toBe(201);
    }

    const res = await getStock(a);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      productId: a.itemId,
      sites: [{ siteId: a.siteId, siteName: 'Company A yard', good: 75, available: 75, seconds: 0, scrap: 0 }],
      inTransit: 0,
    });
  });

  it('rejects PUT, PATCH and DELETE on a movement with 405 and leaves it unchanged', async () => {
    const created = await postMovement(a, { quantityBase: 10, reference: 'PO-1' });
    const before = await prisma.movement.findUniqueOrThrow({ where: { id: created.body.id } });

    for (const method of ['put', 'patch', 'delete'] as const) {
      const res = await request(server)[method](`/api/v1/movements/${created.body.id}`)
        .set(a.headers)
        .send({ quantityBase: 999 });
      expect(res.status).toBe(405);
      expect(res.body).toEqual({ error: 'Movements cannot be changed. Post a reversal instead.' });
    }

    const after = await prisma.movement.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(after).toEqual(before);
  });

  it('stores the logged-in user as the actor and a createdAt timestamp', async () => {
    const startedAt = Date.now();

    const res = await postMovement(a, { quantityBase: 12.5 });

    expect(res.status).toBe(201);
    expect(res.body.actorId).toBe(a.userId);
    expect(res.body.quantityBase).toBe(12.5);
    const createdAt = new Date(res.body.createdAt).getTime();
    expect(createdAt).toBeGreaterThanOrEqual(startedAt - 5_000);
    expect(createdAt).toBeLessThanOrEqual(Date.now() + 5_000);

    const row = await prisma.movement.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.actorId).toBe(a.userId);
    expect(row.createdAt).toBeInstanceOf(Date);
  });

  it('never takes actorId from the request body', async () => {
    const res = await postMovement(a, { quantityBase: 1, actorId: b.userId });

    expect(res.status).toBe(400);
    expect(await prisma.movement.count()).toBe(0);
  });

  it('returns 401 without a valid token', async () => {
    const withoutToken = [
      request(server).post('/api/v1/movements').send({}),
      request(server).get('/api/v1/movements'),
      request(server).get('/api/v1/stock').query({ productId: a.itemId }),
      // The old temporary headers no longer authenticate anything.
      request(server).get('/api/v1/movements').set({ 'x-company-id': a.companyId, 'x-user-id': a.userId }),
      request(server).get('/api/v1/movements').set('Authorization', `Bearer ${a.token}x`),
    ];
    for (const res of await Promise.all(withoutToken)) {
      expect(res.status).toBe(401);
    }
  });

  it('returns 401 for a deactivated user even with an unexpired token', async () => {
    await prisma.user.update({ where: { id: a.userId }, data: { active: false } });

    const res = await getStock(a);

    expect(res.status).toBe(401);
  });

  it('returns 409 and creates no movement when issuing more than available', async () => {
    await postMovement(a, { type: 'OPENING', quantityBase: 10 });

    const res = await postMovement(a, { type: 'ISSUE', quantityBase: -10.001 });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'Insufficient stock', available: 10 });
    expect(await prisma.movement.count()).toBe(1);
  });

  it('blocks UPDATE and DELETE at database level with a trigger', async () => {
    const created = await postMovement(a, { quantityBase: 10 });

    await expect(
      prisma.movement.update({ where: { id: created.body.id }, data: { quantityBase: 1000 } }),
    ).rejects.toThrow(/immutable/);
    await expect(prisma.movement.delete({ where: { id: created.body.id } })).rejects.toThrow(/immutable/);

    expect(await sumOfMovements(a)).toBe(10);
  });

  it('never goes negative under 50 concurrent issues', { timeout: 60_000 }, async () => {
    await postMovement(a, { type: 'OPENING', quantityBase: 100 }).expect(201);

    const results = await Promise.all(
      Array.from({ length: 50 }, () => postMovement(a, { type: 'ISSUE', quantityBase: -3 })),
    );

    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(33);
    expect(statuses.filter((s) => s === 409)).toHaveLength(17);

    const stock = await getStock(a);
    expect(stock.body.sites[0].good).toBe(1);
    expect(await sumOfMovements(a)).toBe(1);
    expect(await prisma.movement.count()).toBe(34);
  });

  it("hides company A's data from company B", async () => {
    const movement = await postMovement(a, { type: 'OPENING', quantityBase: 100 });

    const checks = [
      getStock(b, a.itemId),
      request(server).get('/api/v1/movements').query({ itemId: a.itemId }).set(b.headers),
      request(server).get(`/api/v1/movements/${movement.body.id}`).set(b.headers),
      postMovement(b, { itemId: a.itemId, quantityBase: 1 }),
      postMovement(b, { siteId: a.siteId, quantityBase: 1 }),
    ];
    for (const res of await Promise.all(checks)) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'Not found' });
    }

    const list = await request(server).get('/api/v1/movements').set(b.headers);
    expect(list.status).toBe(200);
    expect(list.body).toEqual([]);

    // A validly signed token that puts company B's user in company A is rejected.
    const forged = signToken({ userId: b.userId, companyId: a.companyId, role: 'ADMIN' });
    const spoofed = await getStock({ ...a, headers: { Authorization: `Bearer ${forged}` } });
    expect(spoofed.status).toBe(401);
  });

  it('does not count seconds stock as good', async () => {
    await postMovement(a, { type: 'OPENING', quantityBase: 10 });
    await postMovement(a, { type: 'OPENING', grade: 'SECONDS', quantityBase: 4 });
    await postMovement(a, { type: 'OPENING', grade: 'SCRAP', quantityBase: 1.25 });

    const res = await getStock(a);
    expect(res.body.sites[0]).toMatchObject({ good: 10, seconds: 4, scrap: 1.25 });

    // Seconds are not available to issue as good stock.
    const issue = await postMovement(a, { type: 'ISSUE', quantityBase: -12 });
    expect(issue.status).toBe(409);
    expect(issue.body.available).toBe(10);
  });

  it('lists movements newest first for the caller only', async () => {
    await postMovement(a, { type: 'OPENING', quantityBase: 100, reference: 'first' });
    await new Promise((resolve) => setTimeout(resolve, 10)); // distinct createdAt
    await postMovement(a, { type: 'ISSUE', quantityBase: -1, reference: 'second' });
    await postMovement(b, { type: 'OPENING', quantityBase: 7 });

    const res = await request(server).get('/api/v1/movements').query({ itemId: a.itemId }).set(a.headers);

    expect(res.status).toBe(200);
    expect(res.body.map((m: { reference: string }) => m.reference)).toEqual(['second', 'first']);
  });
});
