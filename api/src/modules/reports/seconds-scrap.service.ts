// Seconds and scrap statement (BRD R37, acceptance 8): per site, category and
// item, the SECONDS and SCRAP quantity as at the end of a chosen date, with
// value at cost. Seconds are valued at 50% of the average receipt cost (rule
// 4), scrap at nil.
import { Prisma, StockGrade } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import type { RequestContext } from '../auth/request-context.js';
import { averageReceiptCost } from '../ledger/costing.js';
import { displayNumber } from '../units/units.service.js';

const { Decimal } = Prisma;

/** Dates are business days in India Standard Time (UTC+05:30). */
const BUSINESS_UTC_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const SECONDS_VALUE_SHARE = new Decimal('0.5');

/** Seconds are listed before scrap. */
const GRADE_ORDER = { SECONDS: 0, SCRAP: 1 } as const;

/** Today's date in the business time zone, as YYYY-MM-DD. */
export const businessToday = (now = new Date()): string =>
  new Date(now.getTime() + BUSINESS_UTC_OFFSET_MS).toISOString().slice(0, 10);

/** The last moment of a business date (23:59:59.999 IST), as a UTC instant. */
export function endOfBusinessDay(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999) - BUSINESS_UTC_OFFSET_MS);
}

export const statementQuerySchema = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD')
    .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'date is not a real date')
    .optional(),
  format: z.enum(['json', 'csv']).default('json'),
});

export interface StatementRow {
  siteId: string;
  siteName: string;
  category: string | null;
  itemId: string;
  itemCode: string;
  itemName: string;
  baseUnit: string;
  grade: 'SECONDS' | 'SCRAP';
  quantity: number;
  // Average receipt cost per base unit up to the date; null when no costed receipt exists.
  averageUnitCost: number | null;
  // Seconds: quantity x average cost x 50%. Scrap: 0. Null when the cost is unknown.
  valueAtCost: number | null;
}

export interface SiteTotal {
  siteId: string;
  siteName: string;
  secondsValue: number;
  scrapValue: number;
  totalValue: number;
}

export interface Statement {
  date: string;
  asAt: string;
  rows: StatementRow[];
  siteTotals: SiteTotal[];
  totalValue: number;
}

const money = (v: Prisma.Decimal) => Number(v.toFixed(2));

export async function secondsScrapStatement(ctx: RequestContext, date: string = businessToday()): Promise<Statement> {
  const { companyId } = ctx;
  const asAt = endOfBusinessDay(date);

  const sums = await prisma.movement.groupBy({
    by: ['siteId', 'itemId', 'grade'],
    where: { companyId, grade: { in: [StockGrade.SECONDS, StockGrade.SCRAP] }, createdAt: { lte: asAt } },
    _sum: { quantityBase: true },
  });
  const held = sums.filter((s) => s._sum.quantityBase && !s._sum.quantityBase.isZero());

  const itemIds = [...new Set(held.map((s) => s.itemId))];
  const siteIds = [...new Set(held.map((s) => s.siteId))];
  const [items, sites, costs] = await Promise.all([
    prisma.item.findMany({ where: { id: { in: itemIds }, companyId } }),
    prisma.site.findMany({ where: { id: { in: siteIds }, companyId } }),
    averageReceiptCost(prisma, companyId, itemIds, asAt),
  ]);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const siteById = new Map(sites.map((s) => [s.id, s]));

  const rows: StatementRow[] = held.map((s) => {
    const item = itemById.get(s.itemId)!;
    const quantity = s._sum.quantityBase!;
    const cost = costs.get(s.itemId) ?? null;
    const value =
      s.grade === StockGrade.SCRAP ? new Decimal(0) : cost ? quantity.times(cost).times(SECONDS_VALUE_SHARE) : null;
    return {
      siteId: s.siteId,
      siteName: siteById.get(s.siteId)!.name,
      category: item.category,
      itemId: item.id,
      itemCode: item.code,
      itemName: item.name,
      baseUnit: item.baseUnit,
      grade: s.grade as 'SECONDS' | 'SCRAP',
      quantity: displayNumber(quantity),
      averageUnitCost: cost ? Number(cost.toFixed(4)) : null,
      valueAtCost: value ? money(value) : null,
    };
  });
  rows.sort(
    (a, b) =>
      a.siteName.localeCompare(b.siteName) ||
      (a.category ?? '').localeCompare(b.category ?? '') ||
      a.itemName.localeCompare(b.itemName) ||
      GRADE_ORDER[a.grade] - GRADE_ORDER[b.grade],
  );

  const totals = new Map<string, SiteTotal>();
  for (const r of rows) {
    const t = totals.get(r.siteId) ?? { siteId: r.siteId, siteName: r.siteName, secondsValue: 0, scrapValue: 0, totalValue: 0 };
    const v = r.valueAtCost ?? 0;
    if (r.grade === 'SECONDS') t.secondsValue = money(new Decimal(t.secondsValue).plus(v));
    else t.scrapValue = money(new Decimal(t.scrapValue).plus(v));
    t.totalValue = money(new Decimal(t.secondsValue).plus(t.scrapValue));
    totals.set(r.siteId, t);
  }
  const siteTotals = [...totals.values()];

  return {
    date,
    asAt: asAt.toISOString(),
    rows,
    siteTotals,
    totalValue: money(siteTotals.reduce((sum, t) => sum.plus(t.totalValue), new Decimal(0))),
  };
}

const csvCell = (v: unknown): string => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function statementCsv(st: Statement): string {
  const header = ['date', 'site', 'category', 'item_code', 'item_name', 'grade', 'quantity', 'base_unit', 'average_unit_cost', 'value_at_cost'];
  const lines = [header.join(',')];
  for (const r of st.rows) {
    lines.push([st.date, r.siteName, r.category, r.itemCode, r.itemName, r.grade, r.quantity, r.baseUnit, r.averageUnitCost, r.valueAtCost].map(csvCell).join(','));
  }
  for (const t of st.siteTotals) {
    lines.push([st.date, t.siteName, 'SITE TOTAL', '', '', '', '', '', '', t.totalValue].map(csvCell).join(','));
  }
  lines.push([st.date, 'ALL SITES', 'TOTAL', '', '', '', '', '', '', st.totalValue].map(csvCell).join(','));
  return lines.join('\r\n') + '\r\n';
}

