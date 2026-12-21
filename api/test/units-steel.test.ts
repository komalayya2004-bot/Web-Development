import type { Server } from 'node:http';
import { Prisma, UserRole } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';
import { createTenant, resetDatabase, TEST_PASSWORD, type Tenant } from './helpers.js';

// TMT 12 mm placeholder weights: 0.888 kg/m x 12 m = 10.656 kg per bar.
const KG_PER_METRE = 0.888;
const KG_PER_PIECE = 10.656;

let server: Server;
let a: Tenant;
let b: Tenant;
let tmtId: string;
let steelKgId: string; // KG base with a BAG unit (1 BAG = 50 KG)
let cementId: string; // BAG base with a KG unit (1 KG = 0.02 BAG)
let pipeId: string; // NOS base with an MTR unit (1 MTR = 1/6 NOS)

async function createItem(t: Tenant, data: Omit<Prisma.ItemUncheckedCreateInput, 'companyId'>, units: [string, Prisma.Decimal.Value][] = []) {
  const item = await prisma.item.create({ data: { companyId: t.companyId, ...data } });
  for (const [unit, factor] of units) {
    await prisma.itemUnit.create({
      data: { companyId: t.companyId, itemId: item.id, unit, factorToBase: new Prisma.Decimal(factor).toDecimalPlaces(6) },
    });
  }
  return item.id;
}

/** Another user in tenant t's company, logged in with the given role. */
async function loginAs(t: Tenant, role: UserRole) {
  const email = `${role.toLowerCase()}-${t.companyId.slice(0, 8)}@example.test`;
  await prisma.user.create({
    data: { companyId: t.companyId, name: role, email, role, passwordHash: bcrypt.hashSync(TEST_PASSWORD, 4) },
  });
  const res = await request(server).post('/api/v1/auth/login').send({ email, password: TEST_PASSWORD });
  return { Authorization: `Bearer ${res.body.token}` };
}

function move(body: Record<string, unknown>, t: Tenant = a) {
  return request(server).post('/api/v1/movements').set(t.headers).send({ siteId: t.siteId, type: 'RECEIPT', ...body });
}

async function stock(itemId: string, unit?: string, t: Tenant = a) {
  const res = await request(server)
    .get('/api/v1/stock')
    .query(unit ? { productId: itemId, unit } : { productId: itemId })
    .set(t.headers);
  return res;
}

describe('units and steel', () => {
  beforeAll(async () => {
    server = createApp().listen(0);
  });

  beforeEach(async () => {
    await resetDatabase();
    a = await createTenant(server, 'Company A');
    b = await createTenant(server, 'Company B');
    tmtId = await createItem(
      a,
      { code: 'TMT-12', name: 'TMT 12mm', category: 'Steel', baseUnit: 'KG', isSteel: true, standardLengthM: 12, kgPerMetre: KG_PER_METRE },
      [['NOS', KG_PER_PIECE], ['BUNDLE', KG_PER_PIECE * 10]],
    );
    steelKgId = await createItem(a, { code: 'NAILS', name: 'Nails', baseUnit: 'KG' }, [['BAG', 50]]);
    cementId = await createItem(a, { code: 'CEM', name: 'Cement 50kg', baseUnit: 'BAG' }, [['KG', '0.02']]);
    pipeId = await createItem(a, { code: 'PIPE', name: 'PVC Pipe 6m', category: 'Plumbing', baseUnit: 'NOS' }, [
      ['MTR', new Prisma.Decimal(1).div(6)],
    ]);
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
  });

  it('acceptance 4 part 1: receive 2 t by weight, issue by piece and by kilo, weight and pieces agree', async () => {
    const receipt = await move({ itemId: tmtId, weightKg: 2000, pieces: 188, reference: 'Weighbridge slip 1' });
    expect(receipt.status).toBe(201);
    expect(receipt.body).toMatchObject({ quantityBase: 2000, weightKg: 2000, pieces: 188 });

    const byPiece = await move({ itemId: tmtId, type: 'ISSUE', enteredQuantity: -10, enteredUnit: 'NOS' });
    expect(byPiece.status).toBe(201);
    expect(byPiece.body).toMatchObject({ quantityBase: -106.56, weightKg: -106.56, pieces: -10, enteredUnit: 'NOS' });

    const byKilo = await move({ itemId: tmtId, type: 'ISSUE', quantityBase: -106.56 });
    expect(byKilo.status).toBe(201);
    expect(byKilo.body).toMatchObject({ quantityBase: -106.56, weightKg: -106.56, pieces: -10 });

    const res = await stock(tmtId);
    const yard = res.body.sites.find((s: { siteId: string }) => s.siteId === a.siteId);
    expect(yard.good).toBe(1786.88);
    expect(yard.pieces).toBe(168);
    const expectedKg = yard.pieces * KG_PER_PIECE;
    expect(Math.abs(yard.good - expectedKg) / expectedKg).toBeLessThanOrEqual(0.005);

    // Every steel row stores both pieces and weight.
    const rows = await prisma.movement.findMany({ where: { itemId: tmtId } });
    expect(rows.every((r) => r.pieces !== null && r.weightKg !== null && r.weightKg.equals(r.quantityBase))).toBe(true);
  });

  it('rejects a steel weight that is not a whole number of pieces', async () => {
    await move({ itemId: tmtId, weightKg: 2000, pieces: 188 });

    const res = await move({ itemId: tmtId, type: 'ISSUE', quantityBase: -50 });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Weight does not match a whole number of pieces');
  });

  it('never lets steel pieces go below zero (409)', async () => {
    await move({ itemId: tmtId, weightKg: 200, pieces: 10 });

    const res = await move({ itemId: tmtId, type: 'ISSUE', enteredQuantity: -11, enteredUnit: 'NOS' });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'Insufficient pieces', availablePieces: 10 });
    expect(await prisma.movement.count({ where: { itemId: tmtId } })).toBe(1);
  });

  it('converts an entry in BAG to KG exactly, and KG to BAG', async () => {
    const bags = await move({ itemId: steelKgId, enteredQuantity: 3, enteredUnit: 'bag' });
    expect(bags.status).toBe(201);
    expect(bags.body).toMatchObject({ quantityBase: 150, enteredQuantity: 3, enteredUnit: 'BAG', pieces: null, weightKg: null });

    const kilos = await move({ itemId: cementId, enteredQuantity: 125, enteredUnit: 'KG' });
    expect(kilos.status).toBe(201);
    expect(kilos.body.quantityBase).toBe(2.5);
  });

  it('returns 400 for a unit the item does not allow, and for two ways of giving the quantity', async () => {
    const unknown = await move({ itemId: cementId, enteredQuantity: 1, enteredUnit: 'TONNE' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe('Unit not allowed for this item');

    const both = await move({ itemId: cementId, quantityBase: 1, enteredQuantity: 1, enteredUnit: 'KG' });
    expect(both.status).toBe(400);

    const none = await move({ itemId: cementId });
    expect(none.status).toBe(400);

    expect(await prisma.movement.count()).toBe(0);
  });

  it('rounds each entry once and never drifts the stored total', async () => {
    // 1 MTR = 1/6 pipe = 0.1666... -> stored as 0.167 per entry, rounded once.
    for (let i = 0; i < 30; i++) {
      const res = await move({ itemId: pipeId, enteredQuantity: 1, enteredUnit: 'MTR' });
      expect(res.body.quantityBase).toBe(0.167);
    }

    const rows = await prisma.movement.findMany({ where: { itemId: pipeId } });
    const storedTotal = rows.reduce((sum, r) => sum.plus(r.quantityBase), new Prisma.Decimal(0));
    expect(storedTotal.toFixed(3)).toBe('5.010');

    const { _sum } = await prisma.movement.aggregate({ where: { itemId: pipeId }, _sum: { quantityBase: true } });
    expect(_sum.quantityBase!.toFixed(3)).toBe('5.010');
    expect((await stock(pipeId)).body.sites[0].good).toBe(5.01);
  });

  it('shows stock in a chosen unit, and keeps the default shape without one', async () => {
    await move({ itemId: steelKgId, quantityBase: 175 });

    const inBags = await stock(steelKgId, 'BAG');
    expect(inBags.status).toBe(200);
    expect(inBags.body).toMatchObject({ productId: steelKgId, unit: 'BAG', inTransit: 0 });
    expect(inBags.body.sites[0]).toEqual({ siteId: a.siteId, siteName: 'Company A yard', good: 3.5, seconds: 0, scrap: 0 });

    const plain = await stock(steelKgId);
    expect(Object.keys(plain.body).sort()).toEqual(['inTransit', 'productId', 'sites']);
    expect(Object.keys(plain.body.sites[0]).sort()).toEqual(['good', 'scrap', 'seconds', 'siteId', 'siteName']);
    expect(plain.body.sites[0].good).toBe(175);

    expect((await stock(steelKgId, 'LTR')).status).toBe(400);

    // Steel shows pieces next to good; in NOS the good stock is a piece count.
    await move({ itemId: tmtId, enteredQuantity: 5, enteredUnit: 'NOS' });
    const steelInPieces = await stock(tmtId, 'NOS');
    expect(steelInPieces.body.sites[0]).toMatchObject({ good: 5, pieces: 5 });
  });

  describe('units API', () => {
    it('lists the base unit and allowed units with factors', async () => {
      const res = await request(server).get(`/api/v1/products/${tmtId}/units`).set(a.headers);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        productId: tmtId,
        baseUnit: 'KG',
        isSteel: true,
        steel: { kgPerMetre: KG_PER_METRE, standardLengthM: 12, kgPerPiece: KG_PER_PIECE },
      });
      expect(res.body.units).toEqual([
        { unit: 'KG', factorToBase: 1, isBase: true },
        { unit: 'BUNDLE', factorToBase: 106.56, isBase: false },
        { unit: 'NOS', factorToBase: KG_PER_PIECE, isBase: false },
      ]);
    });

    it('lets an admin add a unit and refuses other roles with 403', async () => {
      const manager = await loginAs(a, UserRole.SHOWROOM_MANAGER);
      const refused = await request(server)
        .post(`/api/v1/products/${cementId}/units`)
        .set(manager)
        .send({ unit: 'TONNE', factorToBase: 20 });
      expect(refused.status).toBe(403);

      const purchase = await loginAs(a, UserRole.PURCHASE);
      const added = await request(server)
        .post(`/api/v1/products/${cementId}/units`)
        .set(purchase)
        .send({ unit: 'tonne', factorToBase: 20 });
      expect(added.status).toBe(201);
      expect(added.body.units).toContainEqual({ unit: 'TONNE', factorToBase: 20, isBase: false });

      const duplicate = await request(server)
        .post(`/api/v1/products/${cementId}/units`)
        .set(a.headers)
        .send({ unit: 'TONNE', factorToBase: 20 });
      expect(duplicate.status).toBe(409);
    });

    it("returns 404 for another company's item", async () => {
      const read = await request(server).get(`/api/v1/products/${cementId}/units`).set(b.headers);
      const write = await request(server)
        .post(`/api/v1/products/${cementId}/units`)
        .set(b.headers)
        .send({ unit: 'TONNE', factorToBase: 20 });

      expect(read.status).toBe(404);
      expect(write.status).toBe(404);
      expect(read.body).toEqual({ error: 'Not found' });
    });
  });
});
