import type { Server } from 'node:http';
import { MovementType, Prisma, SiteType, StockGrade, UserRole } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';
import { businessToday, endOfBusinessDay } from '../src/modules/reports/seconds-scrap.service.js';
import { createTenant, loginAs, resetDatabase, type Tenant } from './helpers.js';

// TMT 12 mm placeholder weights: 0.888 kg/m x 12 m = 10.656 kg per bar.
const KPM = 0.888;
const KG_PER_BAR = 10.656;

let server: Server;
let a: Tenant;
let b: Tenant;
let tmtId: string;
let pipeId: string; // steel pipe: 1.5 kg/m, 6 m (rule 2 default), so 9 kg per pipe
let showroomId: string;

const r3 = (v: number) => Number(v.toFixed(3));

function move(body: Record<string, unknown>, headers = a.headers) {
  return request(server).post('/api/v1/movements').set(headers).send({ siteId: a.siteId, type: 'RECEIPT', ...body });
}

function cut(body: Record<string, unknown>, headers = a.headers) {
  return request(server).post('/api/v1/cuts').set(headers).send({ itemId: tmtId, siteId: a.siteId, ...body });
}

function regrade(body: Record<string, unknown>, headers = a.headers) {
  return request(server)
    .post('/api/v1/regrades')
    .set(headers)
    .send({ itemId: a.itemId, siteId: a.siteId, toGrade: 'SECONDS', reasonCode: 'BREAKAGE', ...body });
}

async function siteStock(itemId: string, siteId: string, headers = a.headers) {
  const res = await request(server).get('/api/v1/stock').query({ productId: itemId }).set(headers);
  expect(res.status).toBe(200);
  return res.body.sites.find((s: { siteId: string }) => s.siteId === siteId);
}

function statement(query: Record<string, string>, headers = a.headers) {
  return request(server).get('/api/v1/reports/seconds-scrap').query(query).set(headers);
}

/** A YYYY-MM-DD business date `days` before today. */
function daysAgo(days: number): string {
  const d = new Date(`${businessToday()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

describe('cutting, grades and the seconds/scrap statement', () => {
  beforeAll(async () => {
    server = createApp().listen(0);
  });

  beforeEach(async () => {
    await resetDatabase();
    a = await createTenant(server, 'Company A');
    b = await createTenant(server, 'Company B');
    tmtId = (
      await prisma.item.create({
        data: { companyId: a.companyId, code: 'TMT-12', name: 'TMT 12mm', category: 'Steel', baseUnit: 'KG', isSteel: true, standardLengthM: 12, kgPerMetre: KPM },
      })
    ).id;
    await prisma.itemUnit.create({ data: { companyId: a.companyId, itemId: tmtId, unit: 'NOS', factorToBase: KG_PER_BAR } });
    pipeId = (
      await prisma.item.create({
        data: { companyId: a.companyId, code: 'GI-PIPE-1IN', name: 'GI Pipe 1in', category: 'Pipes', baseUnit: 'KG', isSteel: true, kgPerMetre: 1.5 },
      })
    ).id;
    showroomId = (
      await prisma.site.create({ data: { companyId: a.companyId, name: 'Company A showroom', type: SiteType.SHOWROOM } })
    ).id;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
  });

  describe('cutting', () => {
    it('acceptance 4 part 2: three cuts keep weight and pieces in agreement, with offcuts in stock', async () => {
      // Part 1: receive 2 t by weight, issue by piece and by kilo.
      expect((await move({ itemId: tmtId, weightKg: 2000, pieces: 188 })).status).toBe(201);
      expect((await move({ itemId: tmtId, type: 'ISSUE', enteredQuantity: -10, enteredUnit: 'NOS' })).status).toBe(201);
      expect((await move({ itemId: tmtId, type: 'ISSUE', quantityBase: -106.56 })).status).toBe(201);

      // Cut 1: a 12 m bar into 5 m + 4 m, leaving a 3 m offcut.
      const c1 = await cut({ fromFullBar: true, cutLengthsM: [5, 4], reference: 'DS-1' });
      expect(c1.status).toBe(201);
      expect(c1.body.remainder).toEqual({ lengthM: 3, weightKg: 2.664, status: 'AVAILABLE' });
      // Cut 2: a 12 m bar into 11.5 m, leaving 0.5 m: below the 1 m TMT minimum, so scrap.
      const c2 = await cut({ fromFullBar: true, cutLengthsM: [11.5] });
      expect(c2.status).toBe(201);
      expect(c2.body.remainder).toEqual({ lengthM: 0.5, weightKg: 0.444, status: 'SCRAPPED' });
      // Cut 3: 0.5 m from the 3 m offcut, leaving a 2.5 m offcut.
      const c3 = await cut({ fromOffcutId: c1.body.offcut.id, cutLengthsM: [0.5] });
      expect(c3.status).toBe(201);
      expect(c3.body.source).toMatchObject({ type: 'OFFCUT', lengthM: 3, weightKg: 2.664 });
      expect(c3.body.remainder).toEqual({ lengthM: 2.5, weightKg: 2.22, status: 'AVAILABLE' });

      // Each cut conserves weight exactly.
      for (const c of [c1, c2, c3]) {
        expect(r3(c.body.issuedWeightKg + c.body.remainder.weightKg)).toBe(c.body.source.weightKg);
      }

      const rows = await prisma.movement.findMany({ where: { itemId: tmtId } });
      const sum = (pred: (m: (typeof rows)[number]) => boolean) =>
        rows.filter(pred).reduce((s, m) => s.plus(m.quantityBase), new Prisma.Decimal(0));
      const weightIn = sum((m) => m.type === MovementType.RECEIPT);
      const issued = sum((m) => m.type === MovementType.ISSUE).neg();
      const scrap = sum((m) => m.grade === StockGrade.SCRAP);
      const offcuts = await prisma.offcut.findMany({ where: { itemId: tmtId, status: 'AVAILABLE' } });
      const offcutWeight = offcuts.reduce((s, o) => s.plus(o.weightKg), new Prisma.Decimal(0));

      const yard = await siteStock(tmtId, a.siteId);
      expect(issued.toFixed(3)).toBe('231.768'); // 213.12 by piece/kilo + 18.648 cut
      expect(scrap.toFixed(3)).toBe('0.444');
      expect(yard.scrap).toBe(0.444);
      expect(yard.good).toBe(1767.788);
      expect(yard.pieces).toBe(166); // 188 - 10 - 10 - 2 bars cut

      // Weight in = issued + offcuts + scrap + full bars still in stock.
      const fullBarWeight = new Prisma.Decimal(yard.good).minus(offcutWeight);
      expect(issued.plus(offcutWeight).plus(scrap).plus(fullBarWeight).toFixed(3)).toBe(weightIn.toFixed(3));
      // Full bars and their piece count agree within 0.5%.
      const expectedKg = yard.pieces * KG_PER_BAR;
      expect(Math.abs(fullBarWeight.toNumber() - expectedKg) / expectedKg).toBeLessThanOrEqual(0.005);

      // Offcuts are found by "at least this long".
      const atLeast2 = await request(server).get('/api/v1/offcuts').query({ itemId: tmtId, minLengthM: 2 }).set(a.headers);
      expect(atLeast2.body.map((o: { lengthM: number }) => o.lengthM)).toEqual([2.5]);
      const atLeast3 = await request(server).get('/api/v1/offcuts').query({ itemId: tmtId, minLengthM: 3 }).set(a.headers);
      expect(atLeast3.body).toEqual([]);
    });

    it('scraps an offcut below 1 m for TMT and below 0.5 m for pipes', async () => {
      await move({ itemId: tmtId, weightKg: 106.56, pieces: 10 });
      await move({ itemId: pipeId, weightKg: 90, pieces: 10 });

      const tmt = await cut({ fromFullBar: true, cutLengthsM: [11.2] });
      expect(tmt.body.remainder.status).toBe('SCRAPPED'); // 0.8 m < 1 m

      const pipeUsable = await cut({ itemId: pipeId, fromFullBar: true, cutLengthsM: [5.4] });
      expect(pipeUsable.status).toBe(201);
      expect(pipeUsable.body.source).toMatchObject({ lengthM: 6, weightKg: 9 }); // rule 2: pipes are 6 m
      expect(pipeUsable.body.remainder).toMatchObject({ lengthM: 0.6, status: 'AVAILABLE' });

      const pipeScrap = await cut({ itemId: pipeId, fromFullBar: true, cutLengthsM: [5.7] });
      expect(pipeScrap.body.remainder).toMatchObject({ lengthM: 0.3, weightKg: 0.45, status: 'SCRAPPED' });
      expect((await siteStock(pipeId, a.siteId)).scrap).toBe(0.45);
    });

    it('rejects cuts that are too long, off a yard, by the wrong role, or from a used offcut', async () => {
      await move({ itemId: tmtId, weightKg: 106.56, pieces: 10 });
      await prisma.movement.create({
        data: { companyId: a.companyId, itemId: tmtId, siteId: showroomId, type: 'OPENING', quantityBase: 10.656, weightKg: 10.656, pieces: 1, actorId: a.userId },
      });

      expect((await cut({ fromFullBar: true, cutLengthsM: [8, 5] })).status).toBe(400);
      expect((await cut({ siteId: showroomId, fromFullBar: true, cutLengthsM: [5] })).status).toBe(400);
      expect((await cut({ cutLengthsM: [5] })).status).toBe(400); // no source

      const manager = await loginAs(server, a, UserRole.SHOWROOM_MANAGER);
      expect((await cut({ fromFullBar: true, cutLengthsM: [5] }, manager)).status).toBe(403);
      const yardSupervisor = await loginAs(server, a, UserRole.YARD_SUPERVISOR);
      const ok = await cut({ fromFullBar: true, cutLengthsM: [5] }, yardSupervisor);
      expect(ok.status).toBe(201);

      expect((await cut({ fromOffcutId: ok.body.offcut.id, cutLengthsM: [1] })).status).toBe(201);
      const again = await cut({ fromOffcutId: ok.body.offcut.id, cutLengthsM: [1] });
      expect(again.status).toBe(409);
      expect(again.body.error).toBe('The offcut is not available');
    });

    it('needs a full bar in stock to cut one (pieces never go negative)', async () => {
      const res = await cut({ fromFullBar: true, cutLengthsM: [5] });
      expect(res.status).toBe(409);
      expect(await prisma.offcut.count()).toBe(0);
    });
  });

  describe('regrading', () => {
    beforeEach(async () => {
      // 100 boxes of tile at Rs 950 a box.
      expect((await move({ itemId: a.itemId, type: 'OPENING', quantityBase: 100, unitCost: 950 })).status).toBe(201);
    });

    it('needs an admin above the limit: 30 boxes by a manager is 403, by an admin is fine', async () => {
      const manager = await loginAs(server, a, UserRole.SHOWROOM_MANAGER);

      const refused = await regrade({ quantity: 30 }, manager);
      expect(refused.status).toBe(403);
      expect(refused.body).toEqual({ error: 'Regrading above the limit needs an administrator' });

      const byAdmin = await regrade({ quantity: 30 });
      expect(byAdmin.status).toBe(201);
      expect(byAdmin.body).toMatchObject({ quantityBase: 30, boxes: 30, valueAtCost: 28500, aboveLimit: true });
      expect(byAdmin.body.movements.map((m: { grade: string; quantityBase: number }) => [m.grade, m.quantityBase])).toEqual([
        ['GOOD', -30],
        ['SECONDS', 30],
      ]);

      // 5 boxes (Rs 4,750) is within the limit; 11 boxes (Rs 10,450) is over it by value.
      expect((await regrade({ quantity: 5 }, manager)).status).toBe(201);
      expect((await regrade({ quantity: 11 }, manager)).status).toBe(403);
    });

    it('counts more than 100 kg as above the limit', async () => {
      await move({ itemId: tmtId, weightKg: 213.12, pieces: 20 });
      const manager = await loginAs(server, a, UserRole.YARD_SUPERVISOR);

      const res = await regrade({ itemId: tmtId, quantity: 10, enteredUnit: 'NOS', toGrade: 'SCRAP' }, manager);

      expect(res.status).toBe(403); // 10 bars = 106.56 kg
      expect((await regrade({ itemId: tmtId, quantity: 9, enteredUnit: 'NOS', toGrade: 'SCRAP' }, manager)).status).toBe(201);
    });

    it('needs a note for OTHER, a reason from the list, and goes only GOOD -> SECONDS/SCRAP or SECONDS -> SCRAP', async () => {
      const other = await regrade({ quantity: 1, reasonCode: 'OTHER' });
      expect(other.status).toBe(400);
      expect(JSON.stringify(other.body)).toContain('Reason OTHER needs a note');

      expect((await regrade({ quantity: 1, reasonCode: 'OTHER', note: 'Chipped corner' })).status).toBe(201);
      expect((await regrade({ quantity: 1, reasonCode: 'NOT_A_REASON' })).status).toBe(400);
      expect((await regrade({ quantity: 1, fromGrade: 'SECONDS', toGrade: 'SCRAP' })).status).toBe(201);
      expect((await regrade({ quantity: 1, fromGrade: 'SECONDS', toGrade: 'SECONDS' })).status).toBe(400);
      expect((await regrade({ quantity: 1, fromGrade: 'SCRAP', toGrade: 'SECONDS' })).status).toBe(400);

      // Regrades only through the regrades workflow, never POST /movements.
      const direct = await move({ itemId: a.itemId, type: 'REGRADE', grade: 'SECONDS', quantityBase: 1 });
      expect(direct.status).toBe(400);
    });

    it('acceptance 2: a showroom user never sees seconds or scrap as available', async () => {
      await move({ itemId: a.itemId, siteId: showroomId, type: 'OPENING', quantityBase: 20, unitCost: 950 });
      await regrade({ siteId: showroomId, quantity: 4 });
      await regrade({ siteId: showroomId, quantity: 1, toGrade: 'SCRAP' });
      const staff = await loginAs(server, a, UserRole.SHOWROOM_STAFF, [showroomId]);

      const showroom = await siteStock(a.itemId, showroomId, staff);
      expect(showroom).toMatchObject({ good: 15, available: 15, seconds: 4, scrap: 1 });

      // Seconds cannot be issued as good stock either.
      const issue = await move({ itemId: a.itemId, siteId: showroomId, type: 'ISSUE', quantityBase: -16 }, staff);
      expect(issue.status).toBe(409);
      expect(issue.body.available).toBe(15);

      expect((await statement({}, staff)).status).toBe(403);
    });
  });

  describe('seconds and scrap statement', () => {
    it('acceptance 8: shows quantities as at a past date, with seconds at 50% of average cost', async () => {
      const past = daysAgo(3);
      const endOfPast = endOfBusinessDay(past);
      const at = (offsetMs: number) => new Date(endOfPast.getTime() + offsetMs);
      const row = (type: MovementType, grade: StockGrade, qty: number, createdAt: Date, unitCost?: number) =>
        prisma.movement.create({
          data: { companyId: a.companyId, itemId: a.itemId, siteId: a.siteId, type, grade, quantityBase: qty, unitCost, actorId: a.userId, createdAt },
        });

      const hour = 60 * 60 * 1000;
      await row('OPENING', 'GOOD', 100, at(-5 * hour), 100);
      await row('RECEIPT', 'GOOD', 100, at(-4 * hour), 200); // average up to the date: 150
      await row('REGRADE', 'GOOD', -10, at(-3 * hour));
      await row('REGRADE', 'SECONDS', 10, at(-3 * hour));
      await row('REGRADE', 'GOOD', -2, at(-2 * hour));
      await row('REGRADE', 'SCRAP', 2, at(-2 * hour));
      // One millisecond after the date: excluded.
      await row('REGRADE', 'GOOD', -1, at(1));
      await row('REGRADE', 'SECONDS', 1, at(1));
      // Today: a dearer receipt and 5 more seconds.
      expect((await move({ itemId: a.itemId, quantityBase: 100, unitCost: 1000 })).status).toBe(201);
      expect((await regrade({ quantity: 5 })).status).toBe(201);

      const res = await statement({ date: past });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ date: past, asAt: endOfPast.toISOString(), totalValue: 750 });
      expect(res.body.rows).toEqual([
        expect.objectContaining({ siteName: 'Company A yard', itemCode: 'TILE-600', grade: 'SECONDS', quantity: 10, averageUnitCost: 150, valueAtCost: 750 }),
        expect.objectContaining({ grade: 'SCRAP', quantity: 2, valueAtCost: 0 }),
      ]);
      expect(res.body.siteTotals).toEqual([
        { siteId: a.siteId, siteName: 'Company A yard', secondsValue: 750, scrapValue: 0, totalValue: 750 },
      ]);

      // Today: 16 seconds at (100x100 + 100x200 + 100x1000) / 300 = 433.3333 average.
      const today = await statement({});
      const seconds = today.body.rows.find((r: { grade: string }) => r.grade === 'SECONDS');
      expect(seconds).toMatchObject({ quantity: 16, averageUnitCost: 433.3333, valueAtCost: 3466.67 });

      const csv = await statement({ date: past, format: 'csv' });
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      expect(csv.text).toContain('date,site,category,item_code,item_name,grade,quantity,base_unit,average_unit_cost,value_at_cost');
      expect(csv.text).toContain(`${past},Company A yard,,TILE-600,Tile 600x600,SECONDS,10,BOX,150,750`);
      expect(csv.text).toContain('SITE TOTAL');

      expect((await statement({ date: '2026-02-30' })).status).toBe(400);
    });

    it('is readable by a general manager and a viewer', async () => {
      const gm = await loginAs(server, a, UserRole.GENERAL_MANAGER);
      const viewer = await loginAs(server, a, UserRole.VIEWER);
      expect((await statement({}, gm)).status).toBe(200);
      expect((await statement({}, viewer)).status).toBe(200);
    });
  });

  it('company B cannot see company A offcuts, cuts or statement', async () => {
    await move({ itemId: tmtId, weightKg: 106.56, pieces: 10 });
    await cut({ fromFullBar: true, cutLengthsM: [5] });
    await move({ itemId: a.itemId, quantityBase: 10, unitCost: 950 });
    await regrade({ quantity: 2 });

    const offcutsByItem = await request(server).get('/api/v1/offcuts').query({ itemId: tmtId }).set(b.headers);
    expect(offcutsByItem.status).toBe(404);
    const allOffcuts = await request(server).get('/api/v1/offcuts').set(b.headers);
    expect(allOffcuts.body).toEqual([]);

    const cutA = await request(server)
      .post('/api/v1/cuts')
      .set(b.headers)
      .send({ itemId: tmtId, siteId: b.siteId, fromFullBar: true, cutLengthsM: [1] });
    expect(cutA.status).toBe(404);
    const regradeA = await request(server)
      .post('/api/v1/regrades')
      .set(b.headers)
      .send({ itemId: a.itemId, siteId: b.siteId, quantity: 1, toGrade: 'SECONDS', reasonCode: 'BREAKAGE' });
    expect(regradeA.status).toBe(404);

    const st = await statement({}, b.headers);
    expect(st.status).toBe(200);
    expect(st.body.rows).toEqual([]);
    expect(st.body.totalValue).toBe(0);
  });
});
