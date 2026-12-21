import { Prisma, UserRole } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { HttpError, notFound } from '../../lib/http-error.js';
import { prisma } from '../../lib/prisma.js';
import { getRequestContext } from '../auth/request-context.js';
import { displayNumber, factorToBase, kgPerPiece, normalizeUnit, standardLengthM, type UnitItem } from './units.service.js';

/** Roles that may add units to an item. */
const UNIT_EDITORS: ReadonlySet<UserRole> = new Set([UserRole.ADMIN, UserRole.PURCHASE]);

const MAX_FACTOR = 1e12; // Decimal(18,6) holds up to 12 integer digits.
const hasAtMost6Decimals = (v: number) => Math.abs(v * 1e6 - Math.round(v * 1e6)) < 1e-4;

const addUnitSchema = z
  .object({
    unit: z
      .string()
      .trim()
      .min(1)
      .max(20)
      .regex(/^[A-Za-z0-9_]+$/, 'Letters, digits and _ only')
      .transform(normalizeUnit),
    // 1 unit = factorToBase x the base unit.
    factorToBase: z
      .number()
      .finite()
      .positive()
      .refine((v) => v < MAX_FACTOR, 'Value is too large')
      .refine(hasAtMost6Decimals, 'At most 6 decimal places'),
  })
  .strict();

const itemIdOf = (raw: string) => {
  const id = z.string().uuid().safeParse(raw);
  if (!id.success) throw notFound();
  return id.data;
};

async function loadItem(companyId: string, itemId: string): Promise<UnitItem> {
  const item = await prisma.item.findFirst({
    where: { id: itemId, companyId },
    include: { units: { select: { unit: true, factorToBase: true }, orderBy: { unit: 'asc' } } },
  });
  if (!item) throw notFound();
  return item;
}

function unitsResponse(item: UnitItem) {
  const perPiece = kgPerPiece(item);
  const length = standardLengthM(item);
  return {
    productId: item.id,
    baseUnit: item.baseUnit,
    isSteel: item.isSteel,
    // Steel only; null otherwise.
    steel: item.isSteel
      ? {
          kgPerMetre: item.kgPerMetre === null ? null : Number(item.kgPerMetre),
          standardLengthM: length === null ? null : Number(length),
          kgPerPiece: perPiece === null ? null : displayNumber(perPiece),
        }
      : null,
    units: [
      { unit: item.baseUnit, factorToBase: 1, isBase: true },
      ...item.units.map((u) => {
        // For steel the piece factor always follows kgPerMetre x standard length.
        let factor: number;
        try {
          factor = Number(factorToBase(item, u.unit));
        } catch {
          factor = Number(u.factorToBase);
        }
        return { unit: u.unit, factorToBase: factor, isBase: false };
      }),
    ],
  };
}

export const unitsRouter = Router();

// The item's base unit and the other units it can be entered or shown in.
unitsRouter.get('/products/:id/units', async (req, res) => {
  const ctx = await getRequestContext(req);
  res.json(unitsResponse(await loadItem(ctx.companyId, itemIdOf(req.params.id))));
});

// Adds a unit to an item. ADMIN or PURCHASE only.
unitsRouter.post('/products/:id/units', async (req, res) => {
  const ctx = await getRequestContext(req);
  if (!UNIT_EDITORS.has(ctx.role)) throw new HttpError(403, 'Only an administrator or purchase can add units');
  const item = await loadItem(ctx.companyId, itemIdOf(req.params.id));
  const { unit, factorToBase: factor } = addUnitSchema.parse(req.body);

  if (unit === normalizeUnit(item.baseUnit)) throw new HttpError(400, 'The base unit is always allowed');
  try {
    await prisma.itemUnit.create({
      data: { companyId: ctx.companyId, itemId: item.id, unit, factorToBase: new Prisma.Decimal(factor) },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new HttpError(409, 'This unit already exists for the item');
    }
    throw err;
  }
  res.status(201).json(unitsResponse(await loadItem(ctx.companyId, item.id)));
});
