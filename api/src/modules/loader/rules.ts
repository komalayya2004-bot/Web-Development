// Row rules for the client item file (BRD R38-R40). Pure functions: no
// database, no file access, so a dry run and a real run plan exactly the same
// thing. The decisions behind each rule are in the README decision log.
import { createHash } from 'node:crypto';
import { ImportRowStatus, MovementType, Prisma } from '@prisma/client';
import { HttpError } from '../../lib/http-error.js';
import { movementInputSchema } from '../ledger/ledger.schemas.js';
import { resolveQuantities, type UnitItem } from '../units/units.service.js';

const { Decimal } = Prisma;
type Decimal = Prisma.Decimal;

/** Stock columns and the site each one loads into. "In transit" is never one of them. */
export const SITE_COLUMNS = [
  { column: 'QTY_GP', site: 'Gandhipuram Showroom', yard: false },
  { column: 'QTY_SC', site: 'Saibaba Colony Showroom', yard: false },
  { column: 'QTY_SN', site: 'Singanallur Showroom', yard: false },
  { column: 'QTY_UK', site: 'Ukkadam Yard', yard: true },
  { column: 'QTY_KP', site: 'Kalapatti Yard', yard: true },
] as const;

export type StockColumn = (typeof SITE_COLUMNS)[number]['column'];

export const COLUMNS = [
  'ITEM_NAME', 'GRP', 'BRAND', 'UOM', 'ALT_UOM', 'CONV', ...SITE_COLUMNS.map((s) => s.column), 'RATE', 'HSN',
] as const;

export type Column = (typeof COLUMNS)[number];
export type CellValue = string | number | null;

/** One non-blank data row of the sheet. rowNumber is the spreadsheet row (the header is row 1). */
export interface RawRow {
  rowNumber: number;
  cells: Partial<Record<Column, CellValue>>;
}

/** Unit spellings in the file and the unit they mean. Keys are upper case, trimmed. */
const UOM_MAP: Record<string, string> = {
  NOS: 'NOS', 'NOS.': 'NOS', NO: 'NOS', 'NO.': 'NOS', PCS: 'NOS', PC: 'NOS',
  KG: 'KG', KGS: 'KG',
  BAG: 'BAG', BAGS: 'BAG',
  MTR: 'MTR', MTRS: 'MTR', RMT: 'MTR',
  MT: 'MT', // metric tonne
  BOX: 'BOX', BOXES: 'BOX',
  SQFT: 'SQFT', SFT: 'SQFT',
  LTR: 'LTR', LTRS: 'LTR', L: 'LTR',
  TIN: 'TIN', PKT: 'PKT', COIL: 'COIL', SET: 'SET',
};

/** Units counted in whole numbers: a fractional quantity is not loaded. */
export const COUNT_UNITS: ReadonlySet<string> = new Set(['NOS', 'BAG', 'BOX', 'TIN', 'PKT', 'SET', 'COIL']);

/** Group codes in the file and the group they mean. Anything else is kept, upper case. */
const GROUP_MAP: Record<string, string> = {
  CEM: 'CEMENT', CEMENT: 'CEMENT',
  STE: 'STEEL', STEEL: 'STEEL',
  TIL: 'TILES', TILE: 'TILES', TILES: 'TILES',
  HAR: 'HARDWARE', HARDWARE: 'HARDWARE',
  FIT: 'FITTINGS', FITTINGS: 'FITTINGS',
  PLU: 'PLUMBING', PLUMBING: 'PLUMBING',
  PAI: 'PAINT', PAINT: 'PAINT',
  ELE: 'ELECTRICAL', ELECTRICAL: 'ELECTRICAL',
  // Also in the real file, by the same pattern (decision log).
  HW: 'HARDWARE',
  SAN: 'SANITARY', SANITARY: 'SANITARY',
  PIP: 'PIPES', PIPE: 'PIPES', PIPES: 'PIPES',
};

export const UNCATEGORISED = 'UNCATEGORISED';

/** A blank group is guessed only when exactly one of these matches the name. */
const GROUP_GUESSES: [RegExp, string][] = [
  [/TMT/, 'STEEL'],
  [/CEMENT|\bPPC|\bOPC/, 'CEMENT'],
  [/\bTILES?\b/, 'TILES'],
  [/\bPIPES?\b/, 'PIPES'],
  [/\b(PAINT|EMULSION|PRIMER|ENAMEL|DISTEMPER)\b/, 'PAINT'],
  [/\b(SWITCH|SWITCHES|MCB|SOCKET|BULB)\b/, 'ELECTRICAL'],
  [/\b(ELBOW|TEE|COUPLER|REDUCER|VALVE|BEND)\b/, 'FITTINGS'],
  [/\b(TAP|CLOSET|BASIN|SINK|SHOWER)\b/, 'SANITARY'],
  [/\b(SCREW|SCREWS|NAIL|NAILS|HINGE|HINGES|BOLT|BOLTS)\b/, 'HARDWARE'],
];

/** Standard TMT weight in kg per metre by bar diameter in mm. */
export const TMT_KG_PER_METRE: Readonly<Record<number, string>> = {
  8: '0.395', 10: '0.617', 12: '0.888', 16: '1.58', 20: '2.47', 25: '3.85',
};
export const STEEL_STANDARD_LENGTH_M = '12';

const STEEL_SIZE = /(?<![\d.])(8|10|12|16|20|25)\s*MM(?![A-Z])/;

export const STEEL_YARD_MESSAGE =
  'Yard steel quantity not loaded: kg vs bundles awaiting client confirmation (open point 5)';

export const MESSAGE_CODES = [
  'NAME_BLANK', 'UOM_UNKNOWN', 'DUPLICATE', 'UOM_MAPPED', 'GROUP_MAPPED', 'GROUP_GUESSED', 'GROUP_UNCATEGORISED',
  'HSN_PADDED', 'HSN_BLANK', 'RATE_ZERO', 'RATE_INVALID', 'QTY_INVALID', 'QTY_NEGATIVE', 'QTY_FRACTIONAL_COUNT',
  'QTY_ROUNDED', 'STEEL_YARD', 'STEEL_NO_WEIGHT', 'STEEL_STOCK_NOT_LOADED', 'STEEL_PIECES_ESTIMATED',
  'CONVERSION_DROPPED', 'CONVERSION_INFERRED', 'STOCK_INVALID',
] as const;
export type MessageCode = (typeof MESSAGE_CODES)[number];

export interface PlannedItem {
  code: string;
  name: string;
  brand: string | null;
  category: string;
  baseUnit: string;
  hsn: string | null;
  isSteel: boolean;
  yardOnlyTransfer: boolean;
  kgPerMetre: string | null;
  standardLengthM: string | null;
  units: { unit: string; factorToBase: string }[];
}

/** One opening movement to post (if its reference is not in the ledger yet). */
export interface PlannedStock {
  siteName: string;
  reference: string;
  quantityBase: number;
  pieces?: number;
  weightKg?: number;
  unitCost?: number;
}

export interface PlannedRow {
  rowNumber: number;
  status: ImportRowStatus;
  itemCode: string | null;
  itemName: string | null;
  messages: string[];
  messageCodes: MessageCode[];
  item: PlannedItem | null;
  stock: PlannedStock[];
  /** Non-zero stock cells of this row that will not be loaded. */
  stockLinesNotLoaded: number;
}

// ---------- small helpers ----------

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

const text = (v: CellValue | undefined): string => (v === null || v === undefined ? '' : collapse(String(v)));

/** A number from a cell: null when blank, NaN when not a number. */
function numberCell(v: CellValue | undefined): Decimal | null | typeof NaN {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? new Decimal(v.toString()) : NaN;
  const s = v.trim().replace(/,/g, '');
  if (s === '') return null;
  return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(s) ? new Decimal(s) : NaN;
}

const isDecimal = (v: unknown): v is Decimal => Decimal.isDecimal(v);

/** The unit a spelling means, or null if it is not recognised. */
export function mapUom(raw: string): string | null {
  return UOM_MAP[raw.trim().toUpperCase()] ?? null;
}

/**
 * Stable item code from the normalised name, brand and unit: a readable part
 * (upper case, non-alphanumerics as "-", at most 40 characters) plus 8 hex
 * characters of SHA-256 of the full key. The same input always gives the same code.
 */
export function itemCode(name: string, brand: string | null, unit: string): string {
  const parts = [name, brand ?? '', unit].map((s) => collapse(s).toUpperCase());
  const hash = createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 8).toUpperCase();
  const readable = parts
    .filter(Boolean)
    .join(' ')
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return `${readable || 'ITEM'}-${hash}`;
}

export const openingReference = (code: string, siteName: string) => `import:${code}:${siteName}`;

const DUMMY_ID = '00000000-0000-4000-8000-000000000000';

/**
 * Checks one opening movement exactly as postMovements will (schema and unit
 * conversion), so a bad line is reported here instead of failing a batch.
 * Returns the error message, or null when it is valid.
 */
function validateOpening(item: PlannedItem, line: PlannedStock): string | null {
  const parsed = movementInputSchema.safeParse({
    itemId: DUMMY_ID,
    siteId: DUMMY_ID,
    type: MovementType.OPENING,
    quantityBase: line.quantityBase,
    pieces: line.pieces,
    weightKg: line.weightKg,
    unitCost: line.unitCost,
    reference: line.reference,
  });
  if (!parsed.success) return parsed.error.issues.map((i) => i.message).join('; ');
  const unitItem: UnitItem = {
    id: DUMMY_ID,
    code: item.code,
    name: item.name,
    category: item.category,
    baseUnit: item.baseUnit,
    isSteel: item.isSteel,
    standardLengthM: item.standardLengthM === null ? null : new Decimal(item.standardLengthM),
    kgPerMetre: item.kgPerMetre === null ? null : new Decimal(item.kgPerMetre),
    units: item.units.map((u) => ({ unit: u.unit, factorToBase: new Decimal(u.factorToBase) })),
  };
  try {
    resolveQuantities(unitItem, parsed.data);
    return null;
  } catch (err) {
    if (err instanceof HttpError) return err.message;
    throw err;
  }
}

// ---------- the rules ----------

class RowMessages {
  messages: string[] = [];
  codes: MessageCode[] = [];
  add(code: MessageCode, message: string) {
    this.codes.push(code);
    this.messages.push(message);
  }
}

function skipped(raw: RawRow, code: MessageCode, message: string, itemCode: string | null, itemName: string | null): PlannedRow {
  const stockLinesNotLoaded = SITE_COLUMNS.filter(({ column }) => {
    const n = numberCell(raw.cells[column]);
    return n !== null && !(isDecimal(n) && n.isZero());
  }).length;
  return {
    rowNumber: raw.rowNumber,
    status: ImportRowStatus.SKIPPED,
    itemCode,
    itemName,
    messages: [message],
    messageCodes: [code],
    item: null,
    stock: [],
    stockLinesNotLoaded,
  };
}

function groupFor(raw: string, upperName: string, msgs: RowMessages): string {
  const key = raw.toUpperCase();
  if (key) {
    const mapped = GROUP_MAP[key] ?? key;
    if (mapped !== key) msgs.add('GROUP_MAPPED', `Group "${raw}" read as ${mapped}`);
    return mapped;
  }
  const matches = [...new Set(GROUP_GUESSES.filter(([re]) => re.test(upperName)).map(([, g]) => g))];
  if (matches.length === 1) {
    msgs.add('GROUP_GUESSED', `Group is blank; set to ${matches[0]} from the item name`);
    return matches[0];
  }
  msgs.add('GROUP_UNCATEGORISED', `Group is blank; set to ${UNCATEGORISED}`);
  return UNCATEGORISED;
}

function hsnFor(cell: CellValue | undefined, msgs: RowMessages): string | null {
  let raw = text(cell);
  if (typeof cell === 'number' && Number.isInteger(cell)) raw = String(cell);
  if (!raw) {
    msgs.add('HSN_BLANK', 'HSN is blank');
    return null;
  }
  if (/^\d{1,3}$/.test(raw)) {
    const padded = raw.padStart(4, '0');
    msgs.add('HSN_PADDED', `HSN "${raw}" padded to "${padded}"`);
    return padded;
  }
  return raw;
}

function unitCostFor(cell: CellValue | undefined, msgs: RowMessages): number | undefined {
  const rate = numberCell(cell);
  if (rate === null || (isDecimal(rate) && rate.isZero())) {
    msgs.add('RATE_ZERO', 'Rate is 0 or blank; opening stock has no unit cost');
    return undefined;
  }
  if (!isDecimal(rate) || rate.isNegative() || rate.greaterThanOrEqualTo(1e14)) {
    msgs.add('RATE_INVALID', `Rate "${text(cell)}" is not a usable price; opening stock has no unit cost`);
    return undefined;
  }
  return rate.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toNumber();
}

/**
 * UOM>ALT_UOM pairs where a CONV above 1 is read as "1 UOM = CONV ALT_UOM",
 * the opposite of the general rule (decision log, pending client confirmation).
 */
export const INVERTED_CONVERSIONS: ReadonlySet<string> = new Set(['NOS>MTR', 'BOX>SQFT']);

function conversionFor(cells: RawRow['cells'], baseUnit: string, msgs: RowMessages): PlannedItem['units'] {
  const altRaw = text(cells.ALT_UOM);
  const conv = numberCell(cells.CONV);
  if (!altRaw && conv === null) return [];
  const drop = (why: string) => {
    msgs.add('CONVERSION_DROPPED', `Conversion dropped: ${why}`);
    return [];
  };
  if (!altRaw || conv === null) return drop('ALT_UOM and CONV must both be given');
  const alt = mapUom(altRaw);
  if (!alt) return drop(`unit "${altRaw}" is not recognised`);
  if (!isDecimal(conv) || conv.lessThanOrEqualTo(0)) return drop(`CONV "${text(cells.CONV)}" must be more than 0`);
  if (alt === baseUnit) return drop(`ALT_UOM ${alt} is the same unit as UOM`);

  let factor = conv;
  if (INVERTED_CONVERSIONS.has(`${baseUnit}>${alt}`) && conv.greaterThan(1)) {
    // The file means 1 UOM = CONV ALT_UOM (a pipe of CONV metres, a box of CONV
    // square feet), so 1 ALT_UOM = 1/CONV UOM.
    factor = new Decimal(1).div(conv);
    msgs.add(
      'CONVERSION_INFERRED',
      `1 ${alt} = 1/${conv.toString()} ${baseUnit}: direction inferred (UOM ${baseUnit}, CONV more than 1), pending client confirmation`,
    );
  }
  const rounded = factor.toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
  if (rounded.isZero()) return drop(`factor 1/${conv.toString()} is too small to store`);
  return [{ unit: alt, factorToBase: rounded.toString() }];
}

/** The steel weight per metre for a TMT size in the name, or null. */
export function steelKgPerMetre(upperName: string): string | null {
  const m = STEEL_SIZE.exec(upperName);
  return m ? TMT_KG_PER_METRE[Number(m[1])] : null;
}

/**
 * Applies every rule to one row. `firstRowByCode` holds the row number of the
 * first row for each item code seen so far; it is updated here.
 */
export function planRow(raw: RawRow, firstRowByCode: Map<string, number>): PlannedRow {
  const name = text(raw.cells.ITEM_NAME);
  if (!name) return skipped(raw, 'NAME_BLANK', 'Item name is blank; row not loaded', null, null);

  const uomRaw = text(raw.cells.UOM);
  const baseUnit = mapUom(uomRaw);
  if (!baseUnit) {
    return skipped(raw, 'UOM_UNKNOWN', `Unit "${uomRaw}" is not recognised; row not loaded`, null, name);
  }

  const brand = text(raw.cells.BRAND).toUpperCase() || null;
  const code = itemCode(name, brand, baseUnit);
  const first = firstRowByCode.get(code);
  if (first !== undefined) {
    return skipped(
      raw,
      'DUPLICATE',
      `Duplicate of row ${first} (same name, brand and unit); stock not added, awaiting client confirmation`,
      code,
      name,
    );
  }
  firstRowByCode.set(code, raw.rowNumber);

  const msgs = new RowMessages();
  if (baseUnit !== uomRaw.toUpperCase()) msgs.add('UOM_MAPPED', `Unit "${uomRaw}" read as ${baseUnit}`);

  const upperName = name.toUpperCase();
  const category = groupFor(text(raw.cells.GRP), upperName, msgs);
  const isSteel = category === 'STEEL' || upperName.includes('TMT');
  const isCement = category === 'CEMENT' || /CEMENT|\bPPC|\bOPC/.test(upperName);

  let kgPerMetre: string | null = null;
  let standardLengthM: string | null = null;
  if (isSteel) {
    kgPerMetre = steelKgPerMetre(upperName);
    if (kgPerMetre) standardLengthM = STEEL_STANDARD_LENGTH_M;
    else msgs.add('STEEL_NO_WEIGHT', 'No bar size (8, 10, 12, 16, 20 or 25 mm) in the name: weight per metre and standard length left blank');
  }

  const hsn = hsnFor(raw.cells.HSN, msgs);
  const units = conversionFor(raw.cells, baseUnit, msgs);
  const unitCost = unitCostFor(raw.cells.RATE, msgs);

  const item: PlannedItem = {
    code,
    name,
    brand,
    category,
    baseUnit,
    hsn,
    isSteel,
    yardOnlyTransfer: isSteel || isCement,
    kgPerMetre,
    standardLengthM,
    units,
  };

  // ---- stock, one line per site column ----
  const stock: PlannedStock[] = [];
  let notLoaded = 0;
  let yardSteelNoted = false;
  let steelBlockNoted = false;
  const kgPerPiece = kgPerMetre ? new Decimal(kgPerMetre).times(STEEL_STANDARD_LENGTH_M) : null;

  for (const { column, site, yard } of SITE_COLUMNS) {
    const cell = raw.cells[column];
    const qty = numberCell(cell);
    if (qty === null || (isDecimal(qty) && qty.isZero())) continue;
    const leaveOut = (code: MessageCode, message: string) => {
      notLoaded += 1;
      msgs.add(code, message);
    };

    if (!isDecimal(qty)) {
      leaveOut('QTY_INVALID', `${column} "${text(cell)}" is not a number; ${site} stock not loaded`);
      continue;
    }
    if (isSteel && yard) {
      notLoaded += 1;
      if (!yardSteelNoted) msgs.add('STEEL_YARD', STEEL_YARD_MESSAGE);
      yardSteelNoted = true;
      continue;
    }
    if (qty.isNegative()) {
      leaveOut('QTY_NEGATIVE', `${column} is negative (${qty.toString()}); ${site} stock not loaded`);
      continue;
    }
    if (COUNT_UNITS.has(baseUnit) && !qty.isInteger()) {
      leaveOut('QTY_FRACTIONAL_COUNT', `${column} ${qty.toString()} is not a whole number of ${baseUnit}; ${site} stock not loaded`);
      continue;
    }
    const rounded = qty.toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
    if (rounded.isZero()) {
      leaveOut('QTY_INVALID', `${column} ${qty.toString()} rounds to 0 at 3 decimals; ${site} stock not loaded`);
      continue;
    }
    if (isSteel && (baseUnit !== 'KG' || !kgPerPiece)) {
      notLoaded += 1;
      if (!steelBlockNoted) {
        const why = baseUnit !== 'KG' ? `the unit is ${baseUnit}, and steel stock is held in KG` : 'its weight per metre is unknown';
        msgs.add('STEEL_STOCK_NOT_LOADED', `Showroom steel stock not loaded: ${why}`);
      }
      steelBlockNoted = true;
      continue;
    }
    if (!rounded.equals(qty)) {
      msgs.add('QTY_ROUNDED', `${column} ${qty.toString()} rounded to ${rounded.toString()} ${baseUnit}`);
    }

    const line: PlannedStock = {
      siteName: site,
      reference: openingReference(code, site),
      quantityBase: rounded.toNumber(),
      unitCost,
    };
    if (isSteel && kgPerPiece) {
      const pieces = rounded.div(kgPerPiece).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
      const expected = pieces.times(kgPerPiece);
      if (pieces.isZero() || rounded.minus(expected).abs().greaterThan(expected.times('0.005'))) {
        msgs.add(
          'STEEL_PIECES_ESTIMATED',
          `${column} ${rounded.toString()} kg is not a whole number of ${kgPerPiece.toString()} kg bars; pieces set to ${pieces.toString()}`,
        );
      }
      line.pieces = pieces.toNumber();
      line.weightKg = line.quantityBase;
    }

    const invalid = validateOpening(item, line);
    if (invalid) {
      leaveOut('STOCK_INVALID', `${column}: ${invalid}; ${site} stock not loaded`);
      continue;
    }
    stock.push(line);
  }

  return {
    rowNumber: raw.rowNumber,
    status: msgs.messages.length > 0 ? ImportRowStatus.CORRECTED : ImportRowStatus.LOADED,
    itemCode: code,
    itemName: name,
    messages: msgs.messages,
    messageCodes: msgs.codes,
    item,
    stock,
    stockLinesNotLoaded: notLoaded,
  };
}

/** Plans every row of the file, in order. */
export function planRows(rows: RawRow[]): PlannedRow[] {
  const firstRowByCode = new Map<string, number>();
  return rows.map((row) => planRow(row, firstRowByCode));
}
