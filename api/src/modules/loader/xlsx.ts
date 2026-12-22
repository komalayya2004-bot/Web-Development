// Reads the client item file into plain rows for the rules in rules.ts.
import ExcelJS from 'exceljs';
import { COLUMNS, type CellValue, type Column, type RawRow } from './rules.js';

export const SHEET_NAME = 'ITEMMASTER';

/** The file cannot be read as an item file. The run fails with this message. */
export class ImportFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportFileError';
  }
}

/** A cell's value as a string, a number or null (formulas give their cached result). */
function cellValue(value: ExcelJS.CellValue): CellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    if ('richText' in value) return value.richText.map((r) => r.text).join('');
    if ('result' in value) return cellValue(value.result as ExcelJS.CellValue);
    if ('text' in value) return String(value.text);
    if ('error' in value) return null;
  }
  return String(value);
}

const isBlank = (v: CellValue) => v === null || (typeof v === 'string' && v.trim() === '');

/**
 * Every non-blank data row of the ITEMMASTER sheet with its spreadsheet row
 * number. Row 1 must be the header and hold every column in COLUMNS (any
 * order, case ignored); other columns are ignored.
 */
export async function readItemFile(buffer: Buffer): Promise<RawRow[]> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new ImportFileError('The file is not a readable .xlsx workbook');
  }
  const sheet = workbook.getWorksheet(SHEET_NAME);
  if (!sheet) throw new ImportFileError(`Sheet ${SHEET_NAME} not found`);

  const header = sheet.getRow(1);
  const columnIndex = new Map<Column, number>();
  header.eachCell((cell, col) => {
    const name = String(cellValue(cell.value) ?? '').trim().toUpperCase();
    if ((COLUMNS as readonly string[]).includes(name) && !columnIndex.has(name as Column)) {
      columnIndex.set(name as Column, col);
    }
  });
  const missing = COLUMNS.filter((c) => !columnIndex.has(c));
  if (missing.length > 0) throw new ImportFileError(`Missing columns: ${missing.join(', ')}`);

  const rows: RawRow[] = [];
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const cells: RawRow['cells'] = {};
    for (const [column, index] of columnIndex) cells[column] = cellValue(row.getCell(index).value);
    if (Object.values(cells).every((v) => isBlank(v as CellValue))) return;
    rows.push({ rowNumber, cells });
  });
  return rows;
}
