// A small made-up item file in the client's layout, covering every loader
// rule. Kept as TypeScript (no .xlsx is ever committed); writeFixtureWorkbook
// turns it into a real .xlsx at test time. All names, brands and figures are
// invented.
import ExcelJS from 'exceljs';

export const FIXTURE_FILE = 'ITEMMASTER_FIXTURE.xlsx';

export const HEADER = [
  'ITEM_NAME', 'GRP', 'BRAND', 'UOM', 'ALT_UOM', 'CONV',
  'QTY_GP', 'QTY_SC', 'QTY_SN', 'QTY_UK', 'QTY_KP', 'RATE', 'HSN', 'SUPP',
] as const;

type Cell = string | number | null;
type FixtureRow = Partial<Record<(typeof HEADER)[number], Cell>>;

/** Data rows in sheet order; null is an entirely blank row. The comment is the spreadsheet row number. */
export const ROWS: (FixtureRow | null)[] = [
  /* 2  clean */ { ITEM_NAME: 'Vitrified Tile 600x600 Ivory', GRP: 'TILES', BRAND: ' acme ', UOM: 'BOX', QTY_GP: 10, QTY_SC: 5, RATE: 850, HSN: 6907, SUPP: 'Supplier A' },
  /* 3  UOM "Nos." */ { ITEM_NAME: 'Brass Hinge 4in', GRP: 'HARDWARE', BRAND: 'HINGECO', UOM: 'Nos.', QTY_GP: 12, RATE: 45, HSN: 8302 },
  /* 4  UOM KGS, group HAR, rounded */ { ITEM_NAME: '  Binding   Wire 18G ', GRP: 'HAR', BRAND: 'WIREWORKS', UOM: 'KGS', QTY_GP: 12.5, QTY_SN: 3.25678, RATE: 95, HSN: 7217 },
  /* 5  unknown UOM */ { ITEM_NAME: 'Mystery Widget', GRP: 'HARDWARE', BRAND: 'NONAME', UOM: 'DOZEN', QTY_GP: 4, RATE: 10, HSN: 8302 },
  /* 6  blank name */ { ITEM_NAME: '  ', GRP: 'HARDWARE', BRAND: 'NONAME', UOM: 'NOS', QTY_GP: 3, RATE: 10, HSN: 8302 },
  /* 7  group guessed */ { ITEM_NAME: 'Wall Primer White 20L', GRP: null, BRAND: 'COLOURS', UOM: 'LTR', QTY_GP: 20, RATE: 150, HSN: 3209 },
  /* 8  uncategorised */ { ITEM_NAME: 'Assorted Sundries', GRP: '', BRAND: 'NONAME', UOM: 'PKT', QTY_GP: 7, RATE: 25, HSN: 9603 },
  /* 9  HSN padded, FIT, PCS */ { ITEM_NAME: 'PVC Elbow 1in', GRP: 'FIT', BRAND: 'FLOWLINE', UOM: 'PCS', QTY_GP: 50, RATE: 12, HSN: 391 },
  /* 10 HSN blank, rate 0 */ { ITEM_NAME: 'Ceramic Floor Tile 300x300', GRP: 'Til', BRAND: 'ACME', UOM: 'BOX', QTY_SC: 8, RATE: 0, HSN: null },
  /* 11 negative */ { ITEM_NAME: 'Wall Switch 6A', GRP: 'ELE', BRAND: 'SPARKO', UOM: 'NOS', QTY_GP: -4, QTY_SC: 10, RATE: 60, HSN: 8536 },
  /* 12 fractional count */ { ITEM_NAME: 'Wood Screw 1in Pack', GRP: 'HARDWARE', BRAND: 'FIXIT', UOM: 'PKT', QTY_GP: 2.5, QTY_SN: 3, RATE: 80, HSN: 7318 },
  /* 13 steel, yard */ { ITEM_NAME: 'TMT Bar 12mm Fe500D', GRP: 'STEEL', BRAND: 'IRONCO', UOM: 'KG', QTY_GP: 106.56, QTY_UK: 2000, QTY_KP: 500, RATE: 65, HSN: 7214 },
  /* 14 steel, pieces estimated */ { ITEM_NAME: 'TMT Bar 16 MM Fe550', GRP: 'STE', BRAND: 'IRONCO', UOM: 'KGS', QTY_SC: 100, RATE: 66, HSN: 7214 },
  /* 15 steel, no size */ { ITEM_NAME: 'TMT Binding Rod Assorted', GRP: 'STEEL', BRAND: 'IRONCO', UOM: 'KG', QTY_GP: 40, RATE: 70, HSN: 7214 },
  /* 16 steel in tonnes */ { ITEM_NAME: 'TMT Bar 20mm Fe500', GRP: 'STEEL', BRAND: 'IRONCO', UOM: 'MT', QTY_GP: 1.5, RATE: 64000, HSN: 7214 },
  /* 17 cement, conversion */ { ITEM_NAME: 'PPC Cement 50kg', GRP: 'CEM', BRAND: 'STRONGCEM', UOM: 'BAGS', ALT_UOM: 'KG', CONV: 0.02, QTY_GP: 20, QTY_UK: 100, RATE: 380, HSN: 2523 },
  /* 18 clean, conversion */ { ITEM_NAME: 'Copper Wire 1.5 sqmm', GRP: 'ELECTRICAL', BRAND: 'SPARKO', UOM: 'COIL', ALT_UOM: 'MTR', CONV: 0.01, QTY_GP: 4, RATE: 2500, HSN: 8544 },
  /* 19 NOS/MTR inferred */ { ITEM_NAME: 'PVC Pipe 1in 6m', GRP: 'PIP', BRAND: 'FLOWLINE', UOM: 'NOS', ALT_UOM: 'RMT', CONV: 6, QTY_GP: 30, RATE: 240, HSN: 3917 },
  /* 20 conversion same unit */ { ITEM_NAME: 'Waterproof Sealant', GRP: 'PAINT', BRAND: 'COLOURS', UOM: 'LTR', ALT_UOM: 'LTRS', CONV: 1, QTY_SN: 5, RATE: 400, HSN: 3214 },
  /* 21 conversion missing CONV */ { ITEM_NAME: 'Door Handle Steel', GRP: 'HW', BRAND: 'FIXIT', UOM: 'NOS', ALT_UOM: 'KG', CONV: null, QTY_SN: 6, RATE: 350, HSN: 8302 },
  /* 22 duplicate of 2 */ { ITEM_NAME: 'vitrified  tile 600x600 IVORY', GRP: 'TILES', BRAND: 'ACME', UOM: 'BOX', QTY_GP: 99, RATE: 850, HSN: 6907 },
  /* 23 duplicate of 3 */ { ITEM_NAME: 'Brass Hinge 4in', GRP: 'HARDWARE', BRAND: 'hingeco', UOM: 'PCS', QTY_SC: 7, RATE: 45, HSN: 8302 },
  /* 24 blank row */ null,
  /* 25 clean, yard */ { ITEM_NAME: 'Grout Powder Grey', GRP: 'Tiles', BRAND: 'ACME', UOM: 'KG', QTY_KP: 15.5, RATE: 30, HSN: 3824 },
  /* 26 quantity not a number */ { ITEM_NAME: 'Cable Tie 200mm', GRP: 'ELECTRICAL', BRAND: 'SPARKO', UOM: 'PKT', QTY_GP: 'ten', QTY_SC: 2, RATE: 90, HSN: 3926 },
  /* 27 BOX/SQFT inferred */ { ITEM_NAME: 'Glazed Wall Tile 300x450', GRP: 'TILES', BRAND: 'ACME', UOM: 'BOX', ALT_UOM: 'SQFT', CONV: 15, QTY_GP: 6, RATE: 700, HSN: 6908 },
];

/** Non-blank data rows. */
export const FIXTURE_ROW_COUNT = ROWS.filter((r) => r !== null).length;

/** Writes the fixture as an .xlsx with one sheet, ITEMMASTER. */
export async function writeFixtureWorkbook(filePath: string, rows: (FixtureRow | null)[] = ROWS, sheetName = 'ITEMMASTER') {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  sheet.getRow(1).values = [...HEADER];
  // Rows go at fixed numbers, so a blank row keeps its place and later row numbers stay as commented above.
  rows.forEach((row, i) => {
    if (row !== null) sheet.getRow(i + 2).values = HEADER.map((h) => row[h] ?? null);
  });
  await workbook.xlsx.writeFile(filePath);
}
