import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MovementType, SiteType, StockGrade, UserRole } from '@prisma/client';
import type { Worker } from 'bullmq';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';
import { importItemFile, type ImportTotals } from '../src/modules/loader/import.service.js';
import { itemCode, planRow, SITE_COLUMNS, STEEL_YARD_MESSAGE } from '../src/modules/loader/rules.js';
import { closeImportQueues, startImportWorker } from '../src/workers/import.worker.js';
import { FIXTURE_FILE, FIXTURE_ROW_COUNT, writeFixtureWorkbook } from './fixtures/item-master.fixture.js';
import { createTenant, loginAs, resetDatabase, type Tenant } from './helpers.js';

let server: Server;
let worker: Worker;
let dataDir: string;
const savedEnv = { dir: process.env.IMPORT_DATA_DIR, queue: process.env.IMPORT_QUEUE_NAME };

interface ReportRow {
  rowNumber: number;
  status: 'LOADED' | 'CORRECTED' | 'SKIPPED';
  itemCode: string | null;
  itemName: string | null;
  messages: string[];
}

/** The five sites the item file loads into, in tenant t's company. */
async function createKovaiSites(t: Tenant) {
  for (const { site, yard } of SITE_COLUMNS) {
    await prisma.site.create({ data: { companyId: t.companyId, name: site, type: yard ? SiteType.YARD : SiteType.SHOWROOM } });
  }
}

async function waitForRun(t: Tenant, runId: string) {
  for (let i = 0; i < 300; i++) {
    const res = await request(server).get(`/api/v1/imports/${runId}`).set(t.headers);
    expect(res.status).toBe(200);
    if (res.body.status === 'DONE' || res.body.status === 'FAILED') return res.body;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Import run ${runId} did not finish`);
}

async function runImport(t: Tenant, body: Record<string, unknown> = {}) {
  const res = await request(server).post('/api/v1/imports').set(t.headers).send({ fileName: FIXTURE_FILE, ...body });
  expect(res.status).toBe(202);
  expect(res.body.runId).toEqual(expect.any(String));
  return waitForRun(t, res.body.runId);
}

async function report(t: Tenant, runId: string): Promise<ReportRow[]> {
  const res = await request(server).get(`/api/v1/imports/${runId}/report`).set(t.headers);
  expect(res.status).toBe(200);
  return res.body.rows;
}

const counts = async (t: Tenant) => ({
  items: await prisma.item.count({ where: { companyId: t.companyId } }),
  units: await prisma.itemUnit.count({ where: { companyId: t.companyId } }),
  movements: await prisma.movement.count({ where: { companyId: t.companyId } }),
});

/** Totals that depend only on the file, not on what is already in the database. */
const fileTotals = ({ itemsCreated, itemsUpdated, movementsPosted, movementsExisting, ...rest }: ImportTotals) => rest;

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'stockroom-import-'));
  await writeFixtureWorkbook(path.join(dataDir, FIXTURE_FILE));
  process.env.IMPORT_DATA_DIR = dataDir;
  process.env.IMPORT_QUEUE_NAME = `stockroom-imports-test-${process.pid}-${Date.now()}`;
  worker = startImportWorker();
  server = createApp().listen(0);
});

afterAll(async () => {
  await worker.close();
  await closeImportQueues();
  server.close();
  await rm(dataDir, { recursive: true, force: true });
  if (savedEnv.dir === undefined) delete process.env.IMPORT_DATA_DIR;
  else process.env.IMPORT_DATA_DIR = savedEnv.dir;
  if (savedEnv.queue === undefined) delete process.env.IMPORT_QUEUE_NAME;
  else process.env.IMPORT_QUEUE_NAME = savedEnv.queue;
  await prisma.$disconnect();
  await redis.quit();
});

describe('data loader rules (one run of the fixture)', () => {
  let t: Tenant;
  let run: { id: string; status: string; totals: ImportTotals };
  let rows: Map<number, ReportRow>;

  const row = (n: number) => {
    const r = rows.get(n);
    if (!r) throw new Error(`No report row ${n}`);
    return r;
  };
  const itemFor = (n: number) =>
    prisma.item.findFirstOrThrow({ where: { companyId: t.companyId, code: row(n).itemCode! }, include: { units: true } });
  const siteId = async (name: string) => (await prisma.site.findFirstOrThrow({ where: { companyId: t.companyId, name } })).id;
  const stockAt = async (n: number, site: string) => {
    const item = await itemFor(n);
    return prisma.movement.findMany({ where: { itemId: item.id, siteId: await siteId(site) } });
  };

  beforeAll(async () => {
    await resetDatabase();
    t = await createTenant(server, 'Kovai Import', UserRole.ADMIN);
    await createKovaiSites(t);
    run = await runImport(t);
    rows = new Map((await report(t, run.id)).map((r) => [r.rowNumber, r]));
  });

  it('finishes with totals that add up to the number of data rows', async () => {
    expect(run.status).toBe('DONE');
    const { totals } = run;
    expect(totals.totalRows).toBe(FIXTURE_ROW_COUNT);
    expect(totals.loaded + totals.corrected + totals.skipped).toBe(FIXTURE_ROW_COUNT);
    expect(totals).toMatchObject({
      totalRows: 25,
      loaded: 3,
      corrected: 18,
      skipped: 4,
      itemsCreated: 21,
      itemsUpdated: 0,
      movementsPosted: 22,
      movementsExisting: 0,
      stockLinesNotLoaded: 11,
    });
    expect(rows.size).toBe(FIXTURE_ROW_COUNT);
    const messages = [...rows.values()].reduce((n, r) => n + r.messages.length, 0);
    expect(Object.values(totals.messageCounts).reduce((a, b) => a + b, 0)).toBe(messages);
    expect(totals.messageCounts).toMatchObject({ DUPLICATE: 2, UOM_MAPPED: 5, QTY_NEGATIVE: 1, STEEL_YARD: 1 });

    const c = await counts(t);
    expect(c.items).toBe(1 + 21); // the helper's own item plus the file's
    expect(c.movements).toBe(22);
  });

  it('numbers report rows as spreadsheet rows and leaves blank rows out', () => {
    expect([...rows.keys()]).toEqual([...Array.from({ length: 22 }, (_, i) => i + 2), 25, 26, 27]);
    expect(row(2)).toMatchObject({ status: 'LOADED', itemName: 'Vitrified Tile 600x600 Ivory', messages: [] });
    expect(row(18).status).toBe('LOADED');
    expect(row(25).status).toBe('LOADED');
  });

  it('maps unit spellings and skips a row with an unknown unit', async () => {
    expect(row(3)).toMatchObject({ status: 'CORRECTED', messages: ['Unit "Nos." read as NOS'] });
    expect((await itemFor(3)).baseUnit).toBe('NOS');
    expect((await itemFor(4)).baseUnit).toBe('KG');
    expect((await itemFor(9)).baseUnit).toBe('NOS'); // PCS
    expect((await itemFor(17)).baseUnit).toBe('BAG');
    expect(row(5)).toMatchObject({ status: 'SKIPPED', itemCode: null, messages: ['Unit "DOZEN" is not recognised; row not loaded'] });
  });

  it('cleans names and brands into a stable item code', async () => {
    const item = await itemFor(4);
    expect(item.name).toBe('Binding Wire 18G');
    expect((await itemFor(2)).brand).toBe('ACME');
    expect(row(2).itemCode).toBe(itemCode('Vitrified Tile 600x600 Ivory', 'ACME', 'BOX'));
    expect(row(2).itemCode).toMatch(/^VITRIFIED-TILE-600X600-IVORY-ACME-BOX-[0-9A-F]{8}$/);
    expect(itemCode(' vitrified  TILE 600x600 ivory', 'acme', 'BOX')).toBe(row(2).itemCode);
  });

  it('maps group codes, guesses an obvious blank group and marks the rest UNCATEGORISED', async () => {
    expect((await itemFor(4)).category).toBe('HARDWARE');
    expect(row(4).messages).toContain('Group "HAR" read as HARDWARE');
    expect((await itemFor(9)).category).toBe('FITTINGS');
    expect((await itemFor(10)).category).toBe('TILES');
    expect((await itemFor(11)).category).toBe('ELECTRICAL');
    expect((await itemFor(17)).category).toBe('CEMENT');
    expect((await itemFor(19)).category).toBe('PIPES');
    expect((await itemFor(21)).category).toBe('HARDWARE'); // HW
    expect((await itemFor(25)).category).toBe('TILES'); // "Tiles": case only, no message
    expect((await itemFor(7)).category).toBe('PAINT');
    expect(row(7).messages).toEqual(['Group is blank; set to PAINT from the item name']);
    expect((await itemFor(8)).category).toBe('UNCATEGORISED');
    expect(row(8).messages).toEqual(['Group is blank; set to UNCATEGORISED']);
  });

  it('keeps HSN as text padded to 4 digits; a blank HSN stays blank with a message', async () => {
    expect((await itemFor(2)).hsn).toBe('6907');
    expect((await itemFor(9)).hsn).toBe('0391');
    expect(row(9).messages).toContain('HSN "391" padded to "0391"');
    expect((await itemFor(10)).hsn).toBeNull();
    expect(row(10).messages).toContain('HSN is blank');
  });

  it('uses RATE as the unit cost of opening stock; rate 0 leaves it empty with a message', async () => {
    const [tile] = await stockAt(2, 'Gandhipuram Showroom');
    expect(tile).toMatchObject({ type: MovementType.OPENING, grade: StockGrade.GOOD });
    expect(Number(tile.unitCost)).toBe(850);
    expect(Number(tile.quantityBase)).toBe(10);
    const [floor] = await stockAt(10, 'Saibaba Colony Showroom');
    expect(floor.unitCost).toBeNull();
    expect(row(10).messages).toContain('Rate is 0 or blank; opening stock has no unit cost');
  });

  it('does not load a negative quantity; the item and its other sites still load', async () => {
    expect(row(11).status).toBe('CORRECTED');
    expect(row(11).messages).toContain('QTY_GP is negative (-4); Gandhipuram Showroom stock not loaded');
    expect(await stockAt(11, 'Gandhipuram Showroom')).toHaveLength(0);
    const [sc] = await stockAt(11, 'Saibaba Colony Showroom');
    expect(Number(sc.quantityBase)).toBe(10);
  });

  it('does not load a fraction of a count unit; fractions of KG load, rounded to 3 decimals', async () => {
    expect(row(12).messages).toContain('QTY_GP 2.5 is not a whole number of PKT; Gandhipuram Showroom stock not loaded');
    expect(await stockAt(12, 'Gandhipuram Showroom')).toHaveLength(0);
    expect(await stockAt(12, 'Singanallur Showroom')).toHaveLength(1);

    const [gp] = await stockAt(4, 'Gandhipuram Showroom');
    expect(Number(gp.quantityBase)).toBe(12.5);
    const [sn] = await stockAt(4, 'Singanallur Showroom');
    expect(Number(sn.quantityBase)).toBe(3.257);
    expect(row(4).messages).toContain('QTY_SN 3.25678 rounded to 3.257 KG');
  });

  it('marks steel, sets the TMT weight, loads showroom steel and leaves yard steel out', async () => {
    const tmt = await itemFor(13);
    expect(tmt).toMatchObject({ isSteel: true, yardOnlyTransfer: true, baseUnit: 'KG' });
    expect(Number(tmt.kgPerMetre)).toBe(0.888);
    expect(Number(tmt.standardLengthM)).toBe(12);
    expect(row(13).messages).toEqual([STEEL_YARD_MESSAGE]);
    const [gp] = await stockAt(13, 'Gandhipuram Showroom');
    expect(gp).toMatchObject({ pieces: 10 });
    expect(Number(gp.quantityBase)).toBe(106.56);
    expect(Number(gp.weightKg)).toBe(106.56);
    expect(await stockAt(13, 'Ukkadam Yard')).toHaveLength(0);
    expect(await stockAt(13, 'Kalapatti Yard')).toHaveLength(0);

    // 100 kg of 16 mm (18.96 kg bars) is not whole bars: pieces rounded, with a message.
    const [sc] = await stockAt(14, 'Saibaba Colony Showroom');
    expect(sc.pieces).toBe(5);
    expect(Number(sc.quantityBase)).toBe(100);
    expect(row(14).messages).toContain('QTY_SC 100 kg is not a whole number of 18.96 kg bars; pieces set to 5');

    // No size in the name: no weight, so its stock cannot be held as steel.
    const rod = await itemFor(15);
    expect(rod).toMatchObject({ isSteel: true, kgPerMetre: null, standardLengthM: null });
    expect(row(15).messages[0]).toMatch(/^No bar size/);
    expect(row(15).messages).toContain('Showroom steel stock not loaded: its weight per metre is unknown');
    expect(await stockAt(15, 'Gandhipuram Showroom')).toHaveLength(0);

    // Steel in tonnes (MT) is not held in KG, so its stock is not loaded.
    expect((await itemFor(16)).baseUnit).toBe('MT');
    expect(row(16).messages).toContain('Showroom steel stock not loaded: the unit is MT, and steel stock is held in KG');
    expect(await stockAt(16, 'Gandhipuram Showroom')).toHaveLength(0);
  });

  it('marks cement yard-only and loads its yard stock normally', async () => {
    const cement = await itemFor(17);
    expect(cement).toMatchObject({ isSteel: false, yardOnlyTransfer: true });
    const [uk] = await stockAt(17, 'Ukkadam Yard');
    expect(Number(uk.quantityBase)).toBe(100);
    expect((await itemFor(25)).yardOnlyTransfer).toBe(false);
    expect(await stockAt(25, 'Kalapatti Yard')).toHaveLength(1);
  });

  it('keeps a conversion as 1 ALT_UOM = CONV x UOM, inverts NOS/MTR, and drops unusable ones', async () => {
    const units = async (n: number) => (await itemFor(n)).units.map((u) => ({ unit: u.unit, factor: Number(u.factorToBase) }));
    expect(await units(17)).toEqual([{ unit: 'KG', factor: 0.02 }]);
    expect(await units(18)).toEqual([{ unit: 'MTR', factor: 0.01 }]);
    // NOS with ALT_UOM RMT (MTR), CONV 6: one pipe is 6 m, so 1 MTR = 1/6 NOS.
    expect(await units(19)).toEqual([{ unit: 'MTR', factor: 0.166667 }]);
    expect(row(19).messages).toContain(
      '1 MTR = 1/6 NOS: direction inferred (UOM NOS, CONV more than 1), pending client confirmation',
    );
    // BOX with ALT_UOM SQFT, CONV 15: one box covers 15 sq ft, so 1 SQFT = 1/15 BOX.
    expect(await units(27)).toEqual([{ unit: 'SQFT', factor: 0.066667 }]);
    expect(row(27)).toMatchObject({
      status: 'CORRECTED',
      messages: ['1 SQFT = 1/15 BOX: direction inferred (UOM BOX, CONV more than 1), pending client confirmation'],
    });
    const [boxStock] = await stockAt(27, 'Gandhipuram Showroom');
    expect(Number(boxStock.quantityBase)).toBe(6); // stock stays in boxes
    expect(await units(20)).toEqual([]);
    expect(row(20).messages).toContain('Conversion dropped: ALT_UOM LTR is the same unit as UOM');
    expect(await units(21)).toEqual([]);
    expect(row(21).messages).toContain('Conversion dropped: ALT_UOM and CONV must both be given');
  });

  it('inverts only when CONV is more than 1 (BOX/SQFT with CONV 0.5 keeps the general rule)', () => {
    const planned = planRow(
      {
        rowNumber: 2,
        cells: { ITEM_NAME: 'Small Tile', GRP: 'TILES', BRAND: 'ACME', UOM: 'BOX', ALT_UOM: 'SQFT', CONV: 0.5, RATE: 10, HSN: 6908 },
      },
      new Map(),
    );
    expect(planned.item!.units).toEqual([{ unit: 'SQFT', factorToBase: '0.5' }]);
    expect(planned.messages).toEqual([]);
  });

  it('skips a duplicate row (same name, brand and unit) without adding its stock', async () => {
    expect(row(22)).toMatchObject({
      status: 'SKIPPED',
      itemCode: row(2).itemCode,
      messages: ['Duplicate of row 2 (same name, brand and unit); stock not added, awaiting client confirmation'],
    });
    // PCS and Nos. are the same unit, and the brand is compared in upper case.
    expect(row(23).messages).toEqual([
      'Duplicate of row 3 (same name, brand and unit); stock not added, awaiting client confirmation',
    ]);
    const tile = await stockAt(2, 'Gandhipuram Showroom');
    expect(tile.map((m) => Number(m.quantityBase))).toEqual([10]);
    expect(await stockAt(3, 'Saibaba Colony Showroom')).toHaveLength(0);
  });

  it('skips a row with a blank item name', () => {
    expect(row(6)).toMatchObject({ status: 'SKIPPED', itemCode: null, messages: ['Item name is blank; row not loaded'] });
  });

  it('reports a quantity that is not a number and loads the rest of the row', async () => {
    expect(row(26).messages).toEqual(['QTY_GP "ten" is not a number; Gandhipuram Showroom stock not loaded']);
    expect(await stockAt(26, 'Saibaba Colony Showroom')).toHaveLength(1);
  });

  it('posts only OPENING movements with import references, never to "In transit"', async () => {
    expect(await prisma.movement.count({ where: { siteId: t.transitSiteId } })).toBe(0);
    const movements = await prisma.movement.findMany({ where: { companyId: t.companyId } });
    for (const m of movements) {
      expect(m.type).toBe(MovementType.OPENING);
      expect(m.grade).toBe(StockGrade.GOOD);
      expect(m.reference).toMatch(/^import:.+:(Gandhipuram Showroom|Saibaba Colony Showroom|Singanallur Showroom|Ukkadam Yard|Kalapatti Yard)$/);
      expect(m.actorId).toBe(t.userId);
    }
  });

  it('downloads the report as CSV', async () => {
    const res = await request(server).get(`/api/v1/imports/${run.id}/report`).query({ format: 'csv' }).set(t.headers);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toContain(`import-${run.id}.csv`);
    const lines = res.text.trim().split('\r\n');
    expect(lines[0]).toBe('row_number,status,item_code,item_name,messages');
    expect(lines).toHaveLength(1 + FIXTURE_ROW_COUNT);
    expect(lines[1]).toBe(`2,LOADED,${row(2).itemCode},Vitrified Tile 600x600 Ivory,`);
  });
});

describe('data loader runs', () => {
  let t: Tenant;

  beforeEach(async () => {
    await resetDatabase();
    t = await createTenant(server, 'Kovai Import', UserRole.ADMIN);
    await createKovaiSites(t);
  });

  it('gives the same report totals when run twice, with no new items or movements', async () => {
    const first = await runImport(t);
    const afterFirst = await counts(t);
    const second = await runImport(t);
    const afterSecond = await counts(t);

    expect(second.status).toBe('DONE');
    expect(fileTotals(second.totals)).toEqual(fileTotals(first.totals));
    expect(second.totals).toMatchObject({ itemsCreated: 0, itemsUpdated: 21, movementsPosted: 0, movementsExisting: 22 });
    expect(afterSecond).toEqual(afterFirst);

    const firstRows = await report(t, first.id);
    const secondRows = await report(t, second.id);
    expect(secondRows).toEqual(firstRows);
  });

  it('dry run (the CLI path) builds the full report but writes nothing', async () => {
    const { readFile } = await import('node:fs/promises');
    const buffer = await readFile(path.join(dataDir, FIXTURE_FILE));
    const before = await counts(t);
    const dry = await importItemFile({ companyId: t.companyId, userId: t.userId }, buffer, true);
    expect(await counts(t)).toEqual(before);
    expect(await prisma.importRun.count()).toBe(0);
    expect(dry.rows).toHaveLength(FIXTURE_ROW_COUNT);

    // A real run afterwards does exactly what the dry run said it would.
    const real = await runImport(t);
    expect(real.totals).toEqual(dry.totals);
  });

  it('API dry run stores the run and its report only', async () => {
    const before = await counts(t);
    const run = await runImport(t, { dryRun: true });
    expect(run).toMatchObject({ status: 'DONE', dryRun: true });
    expect(run.totals).toMatchObject({ totalRows: FIXTURE_ROW_COUNT, itemsCreated: 21, movementsPosted: 22 });
    expect(await counts(t)).toEqual(before);
    expect(await report(t, run.id)).toHaveLength(FIXTURE_ROW_COUNT);
  });

  it('only an administrator can start or read imports', async () => {
    const purchase = await loginAs(server, t, UserRole.PURCHASE);
    const post = await request(server).post('/api/v1/imports').set(purchase).send({ fileName: FIXTURE_FILE });
    expect(post.status).toBe(403);
    const run = await runImport(t);
    expect((await request(server).get(`/api/v1/imports/${run.id}`).set(purchase)).status).toBe(403);
    expect((await request(server).get(`/api/v1/imports/${run.id}/report`).set(purchase)).status).toBe(403);
    expect((await request(server).post('/api/v1/imports').send({ fileName: FIXTURE_FILE })).status).toBe(401);
  });

  it("hides another company's run (404)", async () => {
    const run = await runImport(t);
    const other = await createTenant(server, 'Other Co', UserRole.ADMIN);
    expect((await request(server).get(`/api/v1/imports/${run.id}`).set(other.headers)).status).toBe(404);
    expect((await request(server).get(`/api/v1/imports/${run.id}/report`).set(other.headers)).status).toBe(404);
    expect((await request(server).get('/api/v1/imports/not-a-uuid').set(t.headers)).status).toBe(404);
  });

  it('refuses a second run while one is queued or running (409)', async () => {
    await prisma.importRun.create({
      data: { companyId: t.companyId, fileName: FIXTURE_FILE, fileHash: 'x', status: 'RUNNING', startedById: t.userId },
    });
    const res = await request(server).post('/api/v1/imports').set(t.headers).send({ fileName: FIXTURE_FILE });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Another import is already queued or running for this company');
  });

  it('reads only files in the data folder (400 for a path, 404 for a missing file)', async () => {
    const send = (fileName: string) => request(server).post('/api/v1/imports').set(t.headers).send({ fileName });
    expect((await send('../secret.xlsx')).status).toBe(400);
    expect((await send('items.csv')).status).toBe(400);
    expect((await send('missing.xlsx')).status).toBe(404);
  });

  it('fails a run whose file has no ITEMMASTER sheet, and records why', async () => {
    await writeFixtureWorkbook(path.join(dataDir, 'wrong-sheet.xlsx'), [], 'Sheet1');
    const res = await request(server).post('/api/v1/imports').set(t.headers).send({ fileName: 'wrong-sheet.xlsx' });
    expect(res.status).toBe(202);
    const run = await waitForRun(t, res.body.runId);
    expect(run).toMatchObject({ status: 'FAILED', error: 'Sheet ITEMMASTER not found' });
    expect((await counts(t)).items).toBe(1);
  });
});
