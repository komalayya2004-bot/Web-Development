// Loads the client's item file (BRD R38-R40): items, their units and opening
// stock, with a row-by-row report. Used by the queue worker (POST
// /api/v1/imports) and by the import:local CLI, which runs it directly.
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ImportRowStatus, ImportStatus, MovementType, Prisma, SiteType, StockGrade, UserRole, type ImportRun } from '@prisma/client';
import { z } from 'zod';
import { HttpError, notFound } from '../../lib/http-error.js';
import { prisma } from '../../lib/prisma.js';
import type { RequestContext } from '../auth/request-context.js';
import { postMovements } from '../ledger/ledger.service.js';
import type { CreateMovementInput } from '../ledger/ledger.schemas.js';
import { planRows, SITE_COLUMNS, type PlannedRow } from './rules.js';
import { ImportFileError, readItemFile } from './xlsx.js';

/** Where data files are read from: IMPORT_DATA_DIR, else api/data. Read on each call so tests can point it elsewhere. */
export function importDataDir(): string {
  return process.env.IMPORT_DATA_DIR ?? fileURLToPath(new URL('../../../data', import.meta.url));
}

/** Items per database transaction. */
const BATCH_ITEMS = 100;
const BATCH_TX_OPTIONS = { maxWait: 20_000, timeout: 120_000 };

export const startImportSchema = z
  .object({
    // A file name in the data directory, never a path.
    fileName: z
      .string()
      .trim()
      .max(200)
      .regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]*\.xlsx$/i, 'fileName must be the name of an .xlsx file in the data folder'),
    dryRun: z.boolean().default(false),
  })
  .strict();

export const reportQuerySchema = z.object({ format: z.enum(['json', 'csv']).default('json') });

export interface ImportTotals {
  totalRows: number;
  loaded: number;
  corrected: number;
  skipped: number;
  itemsCreated: number;
  itemsUpdated: number;
  movementsPosted: number;
  movementsExisting: number;
  stockLinesNotLoaded: number;
  messageCounts: Record<string, number>;
}

export interface ImportResult {
  totals: ImportTotals;
  rows: PlannedRow[];
}

function filePathFor(fileName: string): string {
  if (path.basename(fileName) !== fileName) throw new HttpError(400, 'fileName must not contain a path');
  return path.join(importDataDir(), fileName);
}

const sha256 = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex');

function rowTotals(rows: PlannedRow[]): Omit<ImportTotals, 'itemsCreated' | 'itemsUpdated' | 'movementsPosted' | 'movementsExisting'> {
  const messageCounts: Record<string, number> = {};
  for (const row of rows) for (const code of row.messageCodes) messageCounts[code] = (messageCounts[code] ?? 0) + 1;
  return {
    totalRows: rows.length,
    loaded: rows.filter((r) => r.status === ImportRowStatus.LOADED).length,
    corrected: rows.filter((r) => r.status === ImportRowStatus.CORRECTED).length,
    skipped: rows.filter((r) => r.status === ImportRowStatus.SKIPPED).length,
    stockLinesNotLoaded: rows.reduce((n, r) => n + r.stockLinesNotLoaded, 0),
    messageCounts: Object.fromEntries(Object.entries(messageCounts).sort(([a], [b]) => a.localeCompare(b))),
  };
}

const chunk = <T>(list: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/**
 * Plans the file, then (unless dryRun) writes it:
 *
 * - Items are upserted by (company, code), their fields updated; their units upserted.
 * - Each opening line has reference "import:<code>:<site>" and is posted only
 *   if no OPENING with that reference exists, through postMovements (grade
 *   GOOD, unitCost from RATE), in batches of BATCH_ITEMS items per transaction.
 *
 * A dry run reads the database but writes nothing; its item and movement
 * counts are what a real run would do now.
 */
export async function importItemFile(
  ctx: Pick<RequestContext, 'companyId' | 'userId'>,
  buffer: Buffer,
  dryRun: boolean,
): Promise<ImportResult> {
  const rows = planRows(await readItemFile(buffer));
  const planned = rows.filter((r) => r.item !== null);

  // Sites by name. "In transit" is never one of them, and postMovements refuses it anyway.
  const siteNames = SITE_COLUMNS.map((s) => s.site);
  const sites = await prisma.site.findMany({
    where: { companyId: ctx.companyId, name: { in: siteNames }, type: { not: SiteType.TRANSIT } },
    select: { id: true, name: true },
  });
  const siteIdByName = new Map(sites.map((s) => [s.name, s.id]));
  const missingSites = siteNames.filter((n) => !siteIdByName.has(n));
  if (missingSites.length > 0) throw new ImportFileError(`Sites not found in this company: ${missingSites.join(', ')}`);

  const codes = planned.map((r) => r.item!.code);
  const existingCodes = new Set<string>();
  for (const part of chunk(codes, 1000)) {
    const found = await prisma.item.findMany({ where: { companyId: ctx.companyId, code: { in: part } }, select: { code: true } });
    for (const f of found) existingCodes.add(f.code);
  }
  const existingRefs = new Set(
    (
      await prisma.movement.findMany({
        where: { companyId: ctx.companyId, type: MovementType.OPENING, reference: { startsWith: 'import:' } },
        select: { reference: true },
      })
    ).map((m) => m.reference!),
  );

  const lines = planned.flatMap((r) => r.stock);
  const totals: ImportTotals = {
    ...rowTotals(rows),
    itemsCreated: codes.filter((c) => !existingCodes.has(c)).length,
    itemsUpdated: codes.filter((c) => existingCodes.has(c)).length,
    movementsPosted: lines.filter((l) => !existingRefs.has(l.reference)).length,
    movementsExisting: lines.filter((l) => existingRefs.has(l.reference)).length,
  };
  if (dryRun) return { totals, rows };

  const postCtx: RequestContext = { companyId: ctx.companyId, userId: ctx.userId, role: UserRole.ADMIN };
  for (const batch of chunk(planned, BATCH_ITEMS)) {
    await prisma.$transaction(async (tx) => {
      const inputs: CreateMovementInput[] = [];
      for (const row of batch) {
        const { units, ...fields } = row.item!;
        const data = {
          ...fields,
          kgPerMetre: fields.kgPerMetre === null ? null : new Prisma.Decimal(fields.kgPerMetre),
          standardLengthM: fields.standardLengthM === null ? null : new Prisma.Decimal(fields.standardLengthM),
          active: true,
        };
        const item = await tx.item.upsert({
          where: { companyId_code: { companyId: ctx.companyId, code: fields.code } },
          create: { companyId: ctx.companyId, ...data },
          update: data,
          select: { id: true },
        });
        for (const u of units) {
          const factorToBase = new Prisma.Decimal(u.factorToBase);
          await tx.itemUnit.upsert({
            where: { itemId_unit: { itemId: item.id, unit: u.unit } },
            create: { companyId: ctx.companyId, itemId: item.id, unit: u.unit, factorToBase },
            update: { factorToBase },
          });
        }
        for (const line of row.stock) {
          if (existingRefs.has(line.reference)) continue;
          inputs.push({
            itemId: item.id,
            siteId: siteIdByName.get(line.siteName)!,
            type: MovementType.OPENING,
            grade: StockGrade.GOOD,
            quantityBase: line.quantityBase,
            pieces: line.pieces,
            weightKg: line.weightKg,
            unitCost: line.unitCost,
            reference: line.reference,
          });
        }
      }
      await postMovements(tx, postCtx, inputs);
    }, BATCH_TX_OPTIONS);
  }
  return { totals, rows };
}

// ---------- runs ----------

export type ImportRunDto = ReturnType<typeof toRunDto>;

export function toRunDto(run: ImportRun) {
  return {
    id: run.id,
    fileName: run.fileName,
    fileHash: run.fileHash,
    dryRun: run.dryRun,
    status: run.status,
    totals: {
      totalRows: run.totalRows,
      loaded: run.loaded,
      corrected: run.corrected,
      skipped: run.skipped,
      itemsCreated: run.itemsCreated,
      itemsUpdated: run.itemsUpdated,
      movementsPosted: run.movementsPosted,
      movementsExisting: run.movementsExisting,
      stockLinesNotLoaded: run.stockLinesNotLoaded,
      messageCounts: run.messageCounts as Record<string, number>,
    },
    error: run.error,
    startedById: run.startedById,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}

export const ALREADY_RUNNING = 'Another import is already queued or running for this company';

const requireAdmin = (ctx: RequestContext) => {
  if (ctx.role !== UserRole.ADMIN) throw new HttpError(403, 'Only an administrator can run imports');
};

/** Creates a QUEUED run for a file in the data folder. 404 if the file is missing, 409 if another run is active. */
export async function createRun(ctx: RequestContext, input: z.input<typeof startImportSchema>): Promise<ImportRun> {
  requireAdmin(ctx);
  const { fileName, dryRun } = startImportSchema.parse(input);
  const filePath = filePathFor(fileName);
  const isFile = await stat(filePath).then((s) => s.isFile(), () => false);
  if (!isFile) throw new HttpError(404, 'File not found in the data folder', { fileName });
  const fileHash = sha256(await readFile(filePath));
  try {
    return await prisma.importRun.create({
      data: { companyId: ctx.companyId, fileName, fileHash, dryRun, startedById: ctx.userId },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new HttpError(409, ALREADY_RUNNING);
    throw err;
  }
}

/** Marks a run FAILED (used when it cannot be queued, or the import throws). */
export async function failRun(runId: string, error: string) {
  await prisma.importRun.update({ where: { id: runId }, data: { status: ImportStatus.FAILED, error, finishedAt: new Date() } });
}

/**
 * Runs a QUEUED run to DONE or FAILED. Does nothing if the run is not QUEUED
 * (for example a job delivered twice). The report rows and totals are stored
 * together at the end.
 */
export async function executeRun(runId: string): Promise<ImportRun | null> {
  const claimed = await prisma.importRun.updateMany({
    where: { id: runId, status: ImportStatus.QUEUED },
    data: { status: ImportStatus.RUNNING, startedAt: new Date() },
  });
  if (claimed.count === 0) return null;
  const run = await prisma.importRun.findUniqueOrThrow({ where: { id: runId } });

  try {
    const buffer = await readFile(filePathFor(run.fileName));
    if (sha256(buffer) !== run.fileHash) throw new ImportFileError('The file changed after the import was started');
    const { totals, rows } = await importItemFile({ companyId: run.companyId, userId: run.startedById }, buffer, run.dryRun);

    return await prisma.$transaction(
      async (tx) => {
        for (const part of chunk(rows, 1000)) {
          await tx.importRow.createMany({
            data: part.map((r) => ({
              runId,
              rowNumber: r.rowNumber,
              status: r.status,
              itemCode: r.itemCode,
              itemName: r.itemName,
              messages: r.messages,
              messageCodes: r.messageCodes,
            })),
          });
        }
        return tx.importRun.update({
          where: { id: runId },
          data: { ...totals, status: ImportStatus.DONE, finishedAt: new Date() },
        });
      },
      BATCH_TX_OPTIONS,
    );
  } catch (err) {
    const message = err instanceof ImportFileError || err instanceof HttpError ? err.message : 'The import failed; see the server log';
    if (!(err instanceof ImportFileError)) console.error(`[import] run ${runId} failed`, err);
    await failRun(runId, message);
    return prisma.importRun.findUnique({ where: { id: runId } });
  }
}

async function findRun(ctx: RequestContext, id: string): Promise<ImportRun> {
  requireAdmin(ctx);
  if (!z.string().uuid().safeParse(id).success) throw notFound();
  const run = await prisma.importRun.findFirst({ where: { id, companyId: ctx.companyId } });
  if (!run) throw notFound();
  return run;
}

export async function getRun(ctx: RequestContext, id: string): Promise<ImportRunDto> {
  return toRunDto(await findRun(ctx, id));
}

export interface ReportRow {
  rowNumber: number;
  status: ImportRowStatus;
  itemCode: string | null;
  itemName: string | null;
  messages: string[];
}

export async function getReport(ctx: RequestContext, id: string): Promise<{ run: ImportRunDto; rows: ReportRow[] }> {
  const run = await findRun(ctx, id);
  const rows = await prisma.importRow.findMany({
    where: { runId: run.id },
    orderBy: { rowNumber: 'asc' },
    select: { rowNumber: true, status: true, itemCode: true, itemName: true, messages: true },
  });
  return { run: toRunDto(run), rows };
}

/** CSV cell: quoted when needed; a leading =, +, -, @ is prefixed with ' so spreadsheets do not run it as a formula. */
const csvCell = (v: unknown): string => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function reportCsv(rows: ReportRow[]): string {
  const lines = [['row_number', 'status', 'item_code', 'item_name', 'messages'].join(',')];
  for (const r of rows) lines.push([r.rowNumber, r.status, r.itemCode, r.itemName, r.messages.join(' | ')].map(csvCell).join(','));
  return lines.join('\r\n') + '\r\n';
}
