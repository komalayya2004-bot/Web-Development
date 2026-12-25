// Sample data for local development and staging. Run with: npm run seed
// Safe to run more than once: rows are matched by name, email or code, and
// opening stock is skipped where it already exists.
//
// Every seeded user gets the password in SEED_PASSWORD. It is required (at
// least 12 characters) when NODE_ENV is production or DATABASE_URL points
// anywhere but this machine. Only for a local database does it fall back to
// the shared local password, with a warning. The password is never printed.
import 'dotenv/config';
import { MovementType, OffcutStatus, Prisma, SiteType, StockGrade, UserRole } from '@prisma/client';
import { prisma } from '../src/lib/prisma.js';
import { hashPassword } from '../src/modules/auth/auth.service.js';
import { cut } from '../src/modules/cutting/cutting.service.js';
import { createMovement } from '../src/modules/ledger/ledger.service.js';
import { getTransitSite } from '../src/modules/ledger/transit-site.js';

// Local development only: used when SEED_PASSWORD is unset and the database is on this machine.
const LOCAL_FALLBACK_PASSWORD = 'Test@1234';
const MIN_REMOTE_PASSWORD_LENGTH = 12;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/** A setup problem: printed as a plain message, without a stack trace. */
class SeedConfigError extends Error {}

function isLocalDatabase(databaseUrl: string | undefined): boolean {
  if (!databaseUrl) return false;
  try {
    return LOCAL_HOSTS.has(new URL(databaseUrl).hostname.toLowerCase());
  } catch {
    return false; // Unreadable URL: treat as remote, the stricter case.
  }
}

function seedPassword(): string {
  const password = process.env.SEED_PASSWORD ?? '';
  const isProduction = process.env.NODE_ENV === 'production';
  const isLocal = isLocalDatabase(process.env.DATABASE_URL);

  if (isProduction || !isLocal) {
    const where = isProduction ? 'NODE_ENV is production' : 'DATABASE_URL does not point to localhost or 127.0.0.1';
    if (!password) {
      throw new SeedConfigError(`Refusing to seed: ${where}, so SEED_PASSWORD must be set.`);
    }
    if (password.length < MIN_REMOTE_PASSWORD_LENGTH) {
      throw new SeedConfigError(
        `Refusing to seed: ${where}, so SEED_PASSWORD must be at least ${MIN_REMOTE_PASSWORD_LENGTH} characters.`,
      );
    }
    return password;
  }

  if (!password) {
    console.warn(
      'WARNING: SEED_PASSWORD is not set, so the seeded users get the shared local development password. ' +
        'Use this only on your own machine.',
    );
    return LOCAL_FALLBACK_PASSWORD;
  }
  return password;
}

const KOVAI_SITES = [
  'Gandhipuram Showroom',
  'Saibaba Colony Showroom',
  'Singanallur Showroom',
  'Ukkadam Yard',
  'Kalapatti Yard',
] as const;
type KovaiSite = (typeof KOVAI_SITES)[number];

const KOVAI_USERS: { email: string; name: string; role: UserRole; sites: readonly KovaiSite[] }[] = [
  { email: 'admin@kovai.test', name: 'Kovai Admin', role: UserRole.ADMIN, sites: KOVAI_SITES },
  { email: 'gm@kovai.test', name: 'Kovai General Manager', role: UserRole.GENERAL_MANAGER, sites: KOVAI_SITES },
  { email: 'yard@kovai.test', name: 'Kovai Yard Supervisor', role: UserRole.YARD_SUPERVISOR, sites: ['Ukkadam Yard', 'Kalapatti Yard'] },
  { email: 'purchase@kovai.test', name: 'Kovai Purchase', role: UserRole.PURCHASE, sites: ['Ukkadam Yard'] },
  { email: 'manager@kovai.test', name: 'Kovai Showroom Manager', role: UserRole.SHOWROOM_MANAGER, sites: ['Gandhipuram Showroom', 'Saibaba Colony Showroom'] },
  { email: 'staff@kovai.test', name: 'Kovai Showroom Staff', role: UserRole.SHOWROOM_STAFF, sites: ['Gandhipuram Showroom'] },
  { email: 'viewer@kovai.test', name: 'Kovai Viewer', role: UserRole.VIEWER, sites: ['Singanallur Showroom'] },
];

interface SeedItem {
  code: string;
  name: string;
  category: string;
  baseUnit: string;
  // Transfers of steel (TMT) and cement must start from a YARD site.
  yardOnlyTransfer?: boolean;
  isSteel?: boolean;
  standardLengthM?: number;
  kgPerMetre?: number;
  // Other units: 1 unit = factorToBase x the base unit.
  units?: { unit: string; factorToBase: Prisma.Decimal.Value }[];
}

// PLACEHOLDER steel weights (kg per metre) until the client's standard-weight
// table arrives (client open point 1; see docs/decision-log.md). These are the
// usual nominal values for 12 mm and 16 mm TMT, not Kovai's brand figures.
const TMT_12_KG_PER_METRE = 0.888;
const TMT_16_KG_PER_METRE = 1.58;
const TMT_LENGTH_M = 12;
const BARS_PER_BUNDLE = 10; // Example only; bundle size varies by brand and diameter.

const steelUnits = (kgPerMetre: number) => {
  const kgPerPiece = new Prisma.Decimal(kgPerMetre).times(TMT_LENGTH_M);
  return [
    { unit: 'NOS', factorToBase: kgPerPiece },
    { unit: 'BUNDLE', factorToBase: kgPerPiece.times(BARS_PER_BUNDLE) },
  ];
};

const KOVAI_ITEMS: SeedItem[] = [
  {
    code: 'TMT-12-FE500D', name: 'TMT 12mm Fe500D', category: 'Steel', baseUnit: 'KG', yardOnlyTransfer: true,
    isSteel: true, standardLengthM: TMT_LENGTH_M, kgPerMetre: TMT_12_KG_PER_METRE, units: steelUnits(TMT_12_KG_PER_METRE),
  },
  {
    code: 'TMT-16-FE500D', name: 'TMT 16mm Fe500D', category: 'Steel', baseUnit: 'KG', yardOnlyTransfer: true,
    isSteel: true, standardLengthM: TMT_LENGTH_M, kgPerMetre: TMT_16_KG_PER_METRE, units: steelUnits(TMT_16_KG_PER_METRE),
  },
  { code: 'BIND-WIRE-20G', name: 'Binding Wire 20 Gauge', category: 'Steel', baseUnit: 'KG' },
  // 1 KG = 0.02 of a 50 kg bag.
  { code: 'CEM-PPC-50', name: 'Cement PPC 50kg', category: 'Cement', baseUnit: 'BAG', yardOnlyTransfer: true, units: [{ unit: 'KG', factorToBase: '0.02' }] },
  { code: 'CEM-OPC53-50', name: 'Cement OPC 53 Grade 50kg', category: 'Cement', baseUnit: 'BAG', yardOnlyTransfer: true, units: [{ unit: 'KG', factorToBase: '0.02' }] },
  // 1 MTR = 1/6 of a 6 m pipe (stored as 0.166667).
  { code: 'PVC-1IN-6M', name: 'PVC Pipe 1in 6m', category: 'Plumbing', baseUnit: 'NOS', units: [{ unit: 'MTR', factorToBase: new Prisma.Decimal(1).div(6) }] },
  { code: 'TILE-VIT-600-IVORY', name: 'Vitrified Tile 600x600 Ivory', category: 'Tiles', baseUnit: 'BOX' },
  { code: 'GRANITE-BLACK', name: 'Black Granite Slab', category: 'Stone', baseUnit: 'SQFT' },
  { code: 'PAINT-EMUL-20L', name: 'Interior Emulsion Paint 20L', category: 'Paint', baseUnit: 'LTR' },
  { code: 'WIRE-1.5SQMM', name: 'Copper Wire 1.5 sq mm', category: 'Electrical', baseUnit: 'MTR' },
];

// Sample cost per base unit (rule 4) for opening stock: Rs per kg, bag, box, ...
const OPENING_UNIT_COST: Record<string, number> = {
  'TMT-12-FE500D': 62,
  'TMT-16-FE500D': 62,
  'CEM-PPC-50': 380,
  'PVC-1IN-6M': 210,
  'TILE-VIT-600-IVORY': 950,
  'PAINT-EMUL-20L': 240,
};

const KOVAI_OPENING_STOCK: { code: string; site: KovaiSite; quantity: number; grade?: StockGrade }[] = [
  { code: 'TMT-12-FE500D', site: 'Ukkadam Yard', quantity: 5000 },
  { code: 'TMT-12-FE500D', site: 'Kalapatti Yard', quantity: 2500 },
  { code: 'TMT-16-FE500D', site: 'Ukkadam Yard', quantity: 3200.5 },
  { code: 'CEM-PPC-50', site: 'Gandhipuram Showroom', quantity: 200 },
  { code: 'CEM-PPC-50', site: 'Ukkadam Yard', quantity: 500 },
  { code: 'CEM-PPC-50', site: 'Singanallur Showroom', quantity: 150 },
  { code: 'PVC-1IN-6M', site: 'Gandhipuram Showroom', quantity: 120 },
  { code: 'PVC-1IN-6M', site: 'Saibaba Colony Showroom', quantity: 80 },
  { code: 'TILE-VIT-600-IVORY', site: 'Gandhipuram Showroom', quantity: 60 },
  { code: 'TILE-VIT-600-IVORY', site: 'Saibaba Colony Showroom', quantity: 40 },
  { code: 'TILE-VIT-600-IVORY', site: 'Gandhipuram Showroom', quantity: 8, grade: StockGrade.SECONDS },
  { code: 'PAINT-EMUL-20L', site: 'Saibaba Colony Showroom', quantity: 100 },
];

async function upsertCompany(name: string) {
  return (await prisma.company.findFirst({ where: { name } })) ?? prisma.company.create({ data: { name } });
}

async function upsertSite(companyId: string, name: string, type: SiteType) {
  const existing = await prisma.site.findFirst({ where: { companyId, name } });
  if (!existing) return prisma.site.create({ data: { companyId, name, type } });
  return existing.type === type ? existing : prisma.site.update({ where: { id: existing.id }, data: { type } });
}

/** Creates the company's single "In transit" site if it is missing. */
function ensureTransitSite(companyId: string) {
  return prisma.$transaction((tx) => getTransitSite(tx, companyId));
}

async function upsertUser(
  companyId: string,
  passwordHash: string,
  user: { email: string; name: string; role: UserRole },
  siteIds: string[],
) {
  const email = user.email.toLowerCase();
  const data = { companyId, name: user.name, role: user.role, passwordHash, active: true };
  const saved = await prisma.user.upsert({ where: { email }, create: { email, ...data }, update: data });
  await prisma.userSite.createMany({
    data: siteIds.map((siteId) => ({ userId: saved.id, siteId })),
    skipDuplicates: true,
  });
  return saved;
}

async function upsertItem(companyId: string, item: SeedItem) {
  const data = {
    name: item.name,
    category: item.category,
    baseUnit: item.baseUnit,
    yardOnlyTransfer: item.yardOnlyTransfer ?? false,
    isSteel: item.isSteel ?? false,
    standardLengthM: item.standardLengthM ?? null,
    kgPerMetre: item.kgPerMetre ?? null,
    active: true,
  };
  const saved = await prisma.item.upsert({
    where: { companyId_code: { companyId, code: item.code } },
    create: { companyId, code: item.code, ...data },
    update: data,
  });
  for (const { unit, factorToBase } of item.units ?? []) {
    const factor = new Prisma.Decimal(factorToBase).toDecimalPlaces(6);
    await prisma.itemUnit.upsert({
      where: { itemId_unit: { itemId: saved.id, unit } },
      create: { companyId, itemId: saved.id, unit, factorToBase: factor },
      update: { factorToBase: factor },
    });
  }
  return saved;
}

async function postOpening(
  ctx: { companyId: string; userId: string; role: UserRole },
  itemId: string,
  siteId: string,
  quantity: number,
  grade: StockGrade = StockGrade.GOOD,
  unitCost?: number,
): Promise<boolean> {
  const exists = await prisma.movement.findFirst({
    where: { companyId: ctx.companyId, itemId, siteId, grade, type: MovementType.OPENING },
    select: { id: true },
  });
  if (exists) return false;

  await createMovement(ctx, {
    itemId,
    siteId,
    type: MovementType.OPENING,
    grade,
    quantityBase: quantity,
    unitCost,
    reason: 'Opening stock (sample data)',
  });
  return true;
}

async function main() {
  const passwordHash = await hashPassword(seedPassword());

  // Kovai Build Mart
  const kovai = await upsertCompany('Kovai Build Mart');
  const sites = new Map<KovaiSite, string>();
  for (const name of KOVAI_SITES) {
    const type = name.includes('Yard') ? SiteType.YARD : SiteType.SHOWROOM;
    sites.set(name, (await upsertSite(kovai.id, name, type)).id);
  }
  await ensureTransitSite(kovai.id); // Users are never linked to it.
  const siteId = (name: KovaiSite) => sites.get(name)!;

  const users = new Map<string, string>();
  for (const user of KOVAI_USERS) {
    const saved = await upsertUser(kovai.id, passwordHash, user, user.sites.map(siteId));
    users.set(user.email, saved.id);
  }

  const items = new Map<string, string>();
  for (const item of KOVAI_ITEMS) {
    items.set(item.code, (await upsertItem(kovai.id, item)).id);
  }

  const adminCtx = { companyId: kovai.id, userId: users.get('admin@kovai.test')!, role: UserRole.ADMIN };
  let posted = 0;
  for (const line of KOVAI_OPENING_STOCK) {
    const cost = OPENING_UNIT_COST[line.code];
    if (await postOpening(adminCtx, items.get(line.code)!, siteId(line.site), line.quantity, line.grade, cost)) posted++;
  }

  // One AVAILABLE offcut (BRD R32): cut one TMT 12 mm bar at Ukkadam Yard into
  // an 8 m piece, leaving a 4 m offcut. Skipped once Kovai has any offcut.
  if (!(await prisma.offcut.count({ where: { companyId: kovai.id } }))) {
    const result = await cut(adminCtx, {
      itemId: items.get('TMT-12-FE500D')!,
      siteId: siteId('Ukkadam Yard'),
      fromFullBar: true,
      cutLengthsM: [8],
      reference: 'Sample cut (seed)',
    });
    if (result.offcut?.status !== OffcutStatus.AVAILABLE) throw new Error('Seed offcut was not AVAILABLE');
  }

  // Demo Company B: proves companies are kept apart.
  const companyB = await upsertCompany('Demo Company B');
  const bSite = await upsertSite(companyB.id, 'Demo Warehouse', SiteType.SHOWROOM);
  await ensureTransitSite(companyB.id);
  const bUser = await upsertUser(
    companyB.id,
    passwordHash,
    { email: 'admin@companyb.test', name: 'Company B Admin', role: UserRole.ADMIN },
    [bSite.id],
  );
  const bItem = await upsertItem(companyB.id, { code: 'DEMO-CEM-50', name: 'Demo Cement 50kg', category: 'Cement', baseUnit: 'BAG', yardOnlyTransfer: true });
  if (await postOpening({ companyId: companyB.id, userId: bUser.id, role: UserRole.ADMIN }, bItem.id, bSite.id, 25)) posted++;

  console.log(
    `Seeded Kovai Build Mart (${KOVAI_SITES.length} sites plus "In transit", ${KOVAI_USERS.length} users, ${KOVAI_ITEMS.length} items) ` +
      `and Demo Company B. Opening movements posted this run: ${posted}.`,
  );
  console.log('All seeded users log in with the seed password (not printed).');
}

main()
  .catch((err) => {
    console.error(err instanceof SeedConfigError ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
