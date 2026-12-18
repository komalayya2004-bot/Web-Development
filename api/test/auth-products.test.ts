import type { Server } from 'node:http';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';
import { createTenant, resetDatabase, TEST_PASSWORD, type Tenant } from './helpers.js';

let server: Server;
let kovai: Tenant;
let companyB: Tenant;

function login(email: string, password: string) {
  return request(server).post('/api/v1/auth/login').send({ email, password });
}

function searchProducts(t: Tenant | null, search?: string) {
  const req = request(server).get('/api/v1/products').query(search === undefined ? {} : { search });
  return t ? req.set(t.headers) : req;
}

describe('auth and products API', () => {
  beforeAll(async () => {
    server = createApp().listen(0);
  });

  beforeEach(async () => {
    await resetDatabase();
    kovai = await createTenant(server, 'Test Company K');
    companyB = await createTenant(server, 'Test Company B');
    await prisma.item.createMany({
      data: [
        { companyId: kovai.companyId, code: 'TMT-12-FE500D', name: 'TMT 12mm Fe500D', baseUnit: 'KG' },
        { companyId: kovai.companyId, code: 'CEM-PPC-50', name: 'Cement PPC 50kg', baseUnit: 'BAG' },
        { companyId: kovai.companyId, code: 'CEM-OLD', name: 'Cement Old Stock', baseUnit: 'BAG', active: false },
      ],
    });
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
  });

  describe('POST /api/v1/auth/login', () => {
    it('returns a token and the user, without passwordHash', async () => {
      const res = await login(kovai.email, TEST_PASSWORD);

      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(['token', 'user']);
      expect(res.body.user).toEqual({
        id: kovai.userId,
        name: 'Test Company K storekeeper',
        role: 'ADMIN',
        siteIds: [kovai.siteId],
      });
      expect(JSON.stringify(res.body)).not.toContain('passwordHash');

      const payload = jwt.verify(res.body.token, config.jwtSecret) as jwt.JwtPayload;
      expect(payload).toMatchObject({ userId: kovai.userId, companyId: kovai.companyId, role: 'ADMIN' });
      expect(payload.exp! - payload.iat!).toBe(12 * 60 * 60);
    });

    it('accepts the email in any letter case', async () => {
      const res = await login(kovai.email.toUpperCase(), TEST_PASSWORD);
      expect(res.status).toBe(200);
    });

    it('returns the same 401 for a wrong password, an unknown email and an inactive user', async () => {
      await prisma.user.update({ where: { id: companyB.userId }, data: { active: false } });

      const attempts = await Promise.all([
        login(kovai.email, 'wrong-password'),
        login('nobody@kovai.test', TEST_PASSWORD),
        login(companyB.email, TEST_PASSWORD),
        request(server).post('/api/v1/auth/login').send({}),
      ]);

      for (const res of attempts) {
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: 'Invalid email or password' });
      }
    });
  });

  describe('GET /api/v1/products', () => {
    it('returns 401 without a token', async () => {
      const res = await searchProducts(null, 'cement');
      expect(res.status).toBe(401);
    });

    it('finds active items by part of the name, case-insensitive, sorted by name', async () => {
      const res = await searchProducts(kovai, 'cEmEnT');

      expect(res.status).toBe(200);
      expect(res.body).toEqual([
        { id: expect.any(String), code: 'CEM-PPC-50', name: 'Cement PPC 50kg', baseUnit: 'BAG' },
      ]);
    });

    it('finds items by part of the code', async () => {
      const res = await searchProducts(kovai, 'fe500');
      expect(res.body.map((p: { code: string }) => p.code)).toEqual(['TMT-12-FE500D']);
    });

    it('lists all active items sorted by name when search is empty', async () => {
      const res = await searchProducts(kovai);
      expect(res.body.map((p: { name: string }) => p.name)).toEqual([
        'Cement PPC 50kg',
        'Tile 600x600',
        'TMT 12mm Fe500D',
      ]);
    });

    it('returns at most 50 results', async () => {
      await prisma.item.createMany({
        data: Array.from({ length: 60 }, (_, i) => ({
          companyId: kovai.companyId,
          code: `BULK-${String(i).padStart(2, '0')}`,
          name: `Bulk item ${String(i).padStart(2, '0')}`,
          baseUnit: 'NOS',
        })),
      });

      const res = await searchProducts(kovai, 'bulk');
      expect(res.body).toHaveLength(50);
      expect(res.body[0].name).toBe('Bulk item 00');
    });
  });

  describe('company separation (acceptance: one company cannot read another company\'s stock)', () => {
    it("does not find Kovai's items in company B's search", async () => {
      const res = await searchProducts(companyB, 'cement');

      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    });

    it("returns 404 for Kovai's stock to a company B user", async () => {
      await request(server)
        .post('/api/v1/movements')
        .set(kovai.headers)
        .send({ itemId: kovai.itemId, siteId: kovai.siteId, type: 'OPENING', quantityBase: 100 })
        .expect(201);

      const res = await request(server).get('/api/v1/stock').query({ productId: kovai.itemId }).set(companyB.headers);

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'Not found' });
    });
  });
});
