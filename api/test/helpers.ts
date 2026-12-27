import type { Server } from 'node:http';
import { SiteType, UserRole } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { prisma } from '../src/lib/prisma.js';
import { getTransitSite } from '../src/modules/ledger/transit-site.js';

export const TEST_PASSWORD = 'Test@1234';
export function assertSafeTestDatabase(): void {
  const databaseUrl = process.env.DATABASE_URL;

  const isLocalTestDatabase =
    databaseUrl ===
    'postgresql://stockroom:stockroom@127.0.0.1:5432/stockroom_test';

  const isGitHubActionsDatabase =
    process.env.CI === 'true' &&
    process.env.GITHUB_ACTIONS === 'true' &&
    databaseUrl ===
      'postgresql://stockroom:stockroom@localhost:5432/stockroom';

  if (!isLocalTestDatabase && !isGitHubActionsDatabase) {
    throw new Error('Unsafe test database');
  }
}

// Hashed once per test file instead of once per user, to keep tests fast.
const passwordHash = bcrypt.hashSync(TEST_PASSWORD, 4);

export interface Tenant {
  companyId: string;
  userId: string;
  email: string;
  siteId: string;
  transitSiteId: string;
  itemId: string;
  token: string;
  headers: Record<string, string>;
}

/** Movement rows reject DELETE (trigger), so clean up with TRUNCATE, which row-level triggers do not fire on. */
export async function resetDatabase() {
  assertSafeTestDatabase();

  await prisma.$executeRawUnsafe(
    'TRUNCATE "ImportRow", "ImportRun", "Offcut", "Movement", "ItemUnit", "UserSite", "Item", "Site", "User", "Company" CASCADE',
  );
}

/** Creates a company with one yard, its "In transit" site, one item and one active user, and logs that user in. */
export async function createTenant(server: Server, name: string, role: UserRole = UserRole.ADMIN): Promise<Tenant> {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const email = `admin@${slug}.test`;
  const company = await prisma.company.create({ data: { name } });
  const site = await prisma.site.create({ data: { companyId: company.id, name: `${name} yard`, type: SiteType.YARD } });
  const transit = await prisma.$transaction((tx) => getTransitSite(tx, company.id));
  const user = await prisma.user.create({
    data: {
      companyId: company.id,
      name: `${name} storekeeper`,
      email,
      passwordHash,
      role,
      sites: { create: { siteId: site.id } },
    },
  });
  const item = await prisma.item.create({
    data: { companyId: company.id, code: 'TILE-600', name: 'Tile 600x600', baseUnit: 'BOX' },
  });

  const res = await request(server).post('/api/v1/auth/login').send({ email, password: TEST_PASSWORD });
  if (res.status !== 200) throw new Error(`Test login failed: ${res.status} ${JSON.stringify(res.body)}`);

  return {
    companyId: company.id,
    userId: user.id,
    email,
    siteId: site.id,
    transitSiteId: transit.id,
    itemId: item.id,
    token: res.body.token,
    headers: { Authorization: `Bearer ${res.body.token}` },
  };
}

/** Another user in tenant t's company with the given role, logged in. Returns their auth headers. */
export async function loginAs(server: Server, t: Pick<Tenant, 'companyId'>, role: UserRole, siteIds: string[] = []) {
  const email = `${role.toLowerCase()}-${t.companyId.slice(0, 8)}@example.test`;
  await prisma.user.create({
    data: {
      companyId: t.companyId,
      name: role,
      email,
      role,
      passwordHash,
      sites: { create: siteIds.map((siteId) => ({ siteId })) },
    },
  });
  const res = await request(server).post('/api/v1/auth/login').send({ email, password: TEST_PASSWORD });
  if (res.status !== 200) throw new Error(`Test login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { Authorization: `Bearer ${res.body.token}` };
}
