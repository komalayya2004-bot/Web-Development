// npm run import:local -- [--dry-run] [--file <name>]
//
// Runs the data import directly (no queue) for the Kovai Build Mart company as
// admin@kovai.test, from a file in the data folder, and prints the totals.
// --dry-run builds the full report but writes nothing to the database, not
// even the run.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { UserRole } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { createRun, executeRun, importDataDir, importItemFile, toRunDto, type ImportTotals } from '../modules/loader/import.service.js';

const COMPANY_NAME = 'Kovai Build Mart';
const ADMIN_EMAIL = 'admin@kovai.test';
const DEFAULT_FILE = 'KBM_ITEMMASTER_17NOV.xlsx';

function parseArgs(argv: string[]) {
  let dryRun = false;
  let file = DEFAULT_FILE;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') dryRun = true;
    else if (argv[i] === '--file' && argv[i + 1]) file = argv[++i];
    else throw new Error(`Unknown argument ${argv[i]}. Usage: npm run import:local -- [--dry-run] [--file <name>]`);
  }
  return { dryRun, file };
}

function printTotals(label: string, totals: ImportTotals) {
  const { messageCounts, ...counts } = totals;
  console.log(label);
  for (const [k, v] of Object.entries(counts)) console.log(`  ${k.padEnd(20)} ${v}`);
  console.log('  messages by type');
  for (const [k, v] of Object.entries(messageCounts).sort(([a], [b]) => a.localeCompare(b))) console.log(`    ${k.padEnd(24)} ${v}`);
}

async function main() {
  const { dryRun, file } = parseArgs(process.argv.slice(2));
  const company = await prisma.company.findFirst({ where: { name: COMPANY_NAME } });
  const admin = company && (await prisma.user.findFirst({ where: { companyId: company.id, email: ADMIN_EMAIL, active: true } }));
  if (!company || !admin) throw new Error(`${COMPANY_NAME} or ${ADMIN_EMAIL} not found. Run npm run seed first.`);
  const ctx = { companyId: company.id, userId: admin.id, role: UserRole.ADMIN };

  const started = Date.now();
  if (dryRun) {
    if (path.basename(file) !== file) throw new Error('--file must be a file name in the data folder, not a path');
    const { totals } = await importItemFile(ctx, await readFile(path.join(importDataDir(), file)), true);
    printTotals(`Dry run of ${file} (nothing written)`, totals);
  } else {
    const run = await createRun(ctx, { fileName: file });
    const done = await executeRun(run.id);
    if (!done || done.status !== 'DONE') throw new Error(`Import failed: ${done?.error ?? 'unknown error'}`);
    printTotals(`Import run ${done.id} of ${done.fileName} (${done.status})`, toRunDto(done).totals);
  }
  console.log(`  took ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
