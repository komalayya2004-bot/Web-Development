// Units of measure (BRD R6, R7, R27) and steel pieces/weight (R28, rule 2).
//
// Stock is always held in the item's base unit to 3 decimals. A quantity
// entered in another unit is converted with full precision and rounded to 3
// decimals ONCE, when it becomes the stored base quantity. Converted quantities
// shown to users are rounded for display only and never stored.
import { Prisma, type Item, type ItemUnit } from '@prisma/client';
import { HttpError } from '../../lib/http-error.js';

const { Decimal } = Prisma;
type Decimal = Prisma.Decimal;

/** Stored and displayed quantities have 3 decimals. */
export const QTY_DECIMALS = 3;

/** Units that count whole steel bars or pipes. */
export const PIECE_UNITS: ReadonlySet<string> = new Set(['NOS', 'PCS']);

/** Rule 2 default standard lengths, in metres. */
export const DEFAULT_TMT_LENGTH_M = 12;
export const DEFAULT_PIPE_LENGTH_M = 6;

/** A steel weight may differ from a whole number of pieces by at most 0.5%. */
export const PIECE_WEIGHT_TOLERANCE = new Decimal('0.005');

export const UNIT_NOT_ALLOWED = 'Unit not allowed for this item';
export const WEIGHT_NOT_WHOLE_PIECES = 'Weight does not match a whole number of pieces';

/** An item with the fields the conversions need. */
export type UnitItem = Pick<
  Item,
  'id' | 'code' | 'name' | 'category' | 'baseUnit' | 'isSteel' | 'standardLengthM' | 'kgPerMetre'
> & { units: Pick<ItemUnit, 'unit' | 'factorToBase'>[] };

/** Units are compared in upper case without surrounding spaces. */
export const normalizeUnit = (unit: string): string => unit.trim().toUpperCase();

const round3 = (value: Decimal): Decimal => value.toDecimalPlaces(QTY_DECIMALS, Decimal.ROUND_HALF_UP);

/** A Decimal as a plain number rounded to 3 decimals, for responses only. */
export const displayNumber = (value: Decimal): number => Number(round3(value).toFixed(QTY_DECIMALS));

export const isPipe = (item: Pick<UnitItem, 'category' | 'name' | 'code'>) => /pipe/i.test(`${item.category ?? ''} ${item.name} ${item.code}`);

/**
 * Standard length of one bar or pipe in metres: the item's own value, else
 * rule 2 (6 m for pipes, 12 m for TMT and other steel bars). Null when neither
 * applies.
 */
export function standardLengthM(item: UnitItem): Decimal | null {
  if (item.standardLengthM !== null) return new Decimal(item.standardLengthM);
  if (isPipe(item)) return new Decimal(DEFAULT_PIPE_LENGTH_M);
  if (item.isSteel || /tmt/i.test(`${item.name} ${item.code}`)) return new Decimal(DEFAULT_TMT_LENGTH_M);
  return null;
}

/** Weight of one standard piece in kg (kgPerMetre x standard length), or null if unknown. */
export function kgPerPiece(item: UnitItem): Decimal | null {
  if (!item.isSteel || item.kgPerMetre === null) return null;
  const length = standardLengthM(item);
  return length ? new Decimal(item.kgPerMetre).times(length) : null;
}

function requireKgPerPiece(item: UnitItem): Decimal {
  if (normalizeUnit(item.baseUnit) !== 'KG') {
    throw new HttpError(400, 'Steel items must have base unit KG');
  }
  const perPiece = kgPerPiece(item);
  if (!perPiece || perPiece.lessThanOrEqualTo(0)) {
    throw new HttpError(400, 'Standard weight per metre is not set for this item');
  }
  return perPiece;
}

/**
 * How many base units one `unit` is. The base unit is 1. For a steel item, a
 * piece unit (NOS, PCS) that the item allows is always kgPerMetre x standard
 * length, so pieces and weight can never disagree. Any unit the item does not
 * allow is 400.
 */
export function factorToBase(item: UnitItem, unit: string): Decimal {
  const wanted = normalizeUnit(unit);
  if (wanted === normalizeUnit(item.baseUnit)) return new Decimal(1);
  const row = item.units.find((u) => normalizeUnit(u.unit) === wanted);
  if (!row) throw new HttpError(400, UNIT_NOT_ALLOWED, { unit: wanted });
  if (item.isSteel && PIECE_UNITS.has(wanted)) return requireKgPerPiece(item);
  return new Decimal(row.factorToBase);
}

/**
 * A quantity in `unit` as a base quantity: converted with full precision,
 * then rounded to 3 decimals once.
 */
export function toBase(item: UnitItem, quantity: Prisma.Decimal.Value, unit: string): Decimal {
  return round3(new Decimal(quantity).times(factorToBase(item, unit)));
}

/** A base quantity shown in `unit`, rounded to 3 decimals. For display only; never store it. */
export function fromBase(item: UnitItem, baseQty: Prisma.Decimal.Value, unit: string): number {
  return displayNumber(new Decimal(baseQty).div(factorToBase(item, unit)));
}

/** Steel: weight of a whole number of pieces (signed like pieces), rounded to 3 decimals. */
export function weightForPieces(item: UnitItem, pieces: number): Decimal {
  if (!Number.isInteger(pieces)) throw new HttpError(400, 'Pieces must be a whole number');
  return round3(requireKgPerPiece(item).times(pieces));
}

/**
 * Steel: the whole number of pieces a weight stands for (signed like the
 * weight). Rejects with 400 when the weight is not within 0.5% of a whole,
 * non-zero number of pieces.
 */
export function piecesForWeight(item: UnitItem, weightKg: Prisma.Decimal.Value): number {
  const perPiece = requireKgPerPiece(item);
  const weight = new Decimal(weightKg);
  const pieces = weight.abs().div(perPiece).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  const expected = pieces.times(perPiece);
  if (pieces.isZero() || weight.abs().minus(expected).abs().greaterThan(expected.times(PIECE_WEIGHT_TOLERANCE))) {
    throw new HttpError(400, WEIGHT_NOT_WHOLE_PIECES, { kgPerPiece: displayNumber(perPiece) });
  }
  return weight.isNegative() ? -pieces.toNumber() : pieces.toNumber();
}

/** The quantities one movement stores, once its entry has been converted. */
export interface ResolvedQuantities {
  quantityBase: Decimal;
  pieces: number | null;
  weightKg: Decimal | null;
  enteredQuantity: Decimal | null;
  enteredUnit: string | null;
}

/** The ways a movement's quantity can be given (see movementInputSchema). */
export interface QuantityEntry {
  quantityBase?: number;
  enteredQuantity?: number;
  enteredUnit?: string;
  pieces?: number;
  weightKg?: number;
}

/**
 * Converts one movement's entry to what is stored:
 *
 * - quantityBase: stored as given. For steel without pieces, the pieces are
 *   worked out from the weight (0.5% rule); pieces and weightKg given with it
 *   (service code such as cutting) are kept as given.
 * - enteredQuantity + enteredUnit: converted to the base unit (rounded once).
 *   For steel, a piece unit gives weight = pieces x kgPerPiece; any other unit
 *   gives the weight and the pieces follow from it (0.5% rule).
 * - weightKg + pieces (steel only, e.g. a bundle received by weight with a
 *   piece count): quantityBase = weightKg; the count is kept as given.
 *
 * Steel movements always store both pieces and weightKg, signed like quantityBase.
 */
export function resolveQuantities(item: UnitItem, entry: QuantityEntry): ResolvedQuantities {
  let quantityBase: Decimal;
  let pieces: number | null = entry.pieces ?? null;
  let weightKg: Decimal | null = entry.weightKg === undefined ? null : new Decimal(entry.weightKg);
  let enteredQuantity: Decimal | null = null;
  let enteredUnit: string | null = null;

  if (entry.enteredQuantity !== undefined && entry.enteredUnit !== undefined) {
    enteredQuantity = new Decimal(entry.enteredQuantity);
    enteredUnit = normalizeUnit(entry.enteredUnit);
    if (item.isSteel && PIECE_UNITS.has(enteredUnit)) {
      factorToBase(item, enteredUnit); // 400 if the item does not allow this unit
      pieces = entry.enteredQuantity;
      quantityBase = weightForPieces(item, pieces);
    } else {
      quantityBase = toBase(item, enteredQuantity, enteredUnit);
      if (item.isSteel) pieces = piecesForWeight(item, quantityBase);
    }
    weightKg = item.isSteel ? quantityBase : null;
  } else if (entry.quantityBase !== undefined) {
    quantityBase = new Decimal(entry.quantityBase);
    if (item.isSteel) {
      requireKgPerPiece(item);
      weightKg ??= quantityBase;
      pieces ??= piecesForWeight(item, quantityBase);
    }
  } else {
    if (!item.isSteel) throw new HttpError(400, 'Weight and pieces can be given only for steel items');
    requireKgPerPiece(item);
    quantityBase = new Decimal(entry.weightKg!);
    if (!Number.isInteger(pieces)) throw new HttpError(400, 'Pieces must be a whole number');
  }

  if (quantityBase.isZero()) throw new HttpError(400, 'Quantity rounds to zero in the base unit');
  if (item.isSteel) {
    if (!weightKg!.equals(quantityBase)) throw new HttpError(400, 'For steel, weightKg must equal quantityBase');
    if (pieces !== 0 && Math.sign(pieces!) !== (quantityBase.isNegative() ? -1 : 1)) {
      throw new HttpError(400, 'Pieces and weight must have the same sign');
    }
  }
  return { quantityBase, pieces, weightKg, enteredQuantity, enteredUnit };
}
