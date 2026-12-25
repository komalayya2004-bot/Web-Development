# StockRoom

Multi-company stock control system. This repo currently contains the project skeleton only.

| Part | Tech | Port |
| ---- | ---- | ---- |
| `web/` | React 18 + TypeScript (Vite) | 5173 |
| `api/` | Node.js 22 + TypeScript + Express + Socket.io | 4000 |
| Database | PostgreSQL 16 via Prisma | 5432 |
| Queue / cache | Redis 7 + BullMQ | 6379 |

All API routes live under `/api/v1`. Socket.io is served at the path `/api/v1/socket.io`. In development, Vite proxies `/api` to `http://localhost:4000`.

## Prerequisites

- Node.js 22.12 or newer (`node -v`)
- Docker Desktop (running)

## 1. Install dependencies

```powershell
cd api
npm install
cd ..\web
npm install
cd ..
```

`npm install` in `api/` also runs `prisma generate`.

## 2. Configure the API environment

```powershell
Copy-Item api\.env.example api\.env
```

Edit `api/.env` and set `DATABASE_URL`, `REDIS_URL` and `JWT_SECRET`. For the Docker services below, the local dev values are:

```
DATABASE_URL=postgresql://stockroom:stockroom@localhost:5432/stockroom
REDIS_URL=redis://localhost:6379
JWT_SECRET=<a long random string>
```

`JWT_SECRET` signs login tokens. Use a different random value in every environment; changing it logs everyone out.

`api/.env` is git-ignored. Never commit it.

## 3. Start Postgres and Redis

```powershell
docker compose up -d --wait
```

If port 5432 is already used on your machine (for example, by a locally installed PostgreSQL service), choose another host port and update `DATABASE_URL` to match:

```powershell
$env:POSTGRES_PORT = "5433"; docker compose up -d --wait
```

Stop the services with `docker compose down`. Add `-v` to also delete the database volume.

## 4. Run database migrations

```powershell
cd api
npm run prisma:migrate
```

This runs `prisma migrate dev`, which applies pending migrations and creates new ones when `prisma/schema.prisma` changes. In CI and production, use `npx prisma migrate deploy`.

### Sample data (local and staging only)

```powershell
cd api
npm run seed
```

This creates the company "Kovai Build Mart" (3 showrooms, 2 yards and the "In transit" site, 10 items, opening stock) and "Demo Company B" (1 site, 1 user, 1 item). It is safe to run again: nothing is duplicated, and each run sets every seeded user's password again.

`npm test` empties these tables, so run `npm run seed` again after running the tests locally.

#### SEED_PASSWORD

Every seeded user gets the password in the `SEED_PASSWORD` environment variable. The seed never prints it.

- **Local database** (`DATABASE_URL` host is `localhost` or `127.0.0.1`): `SEED_PASSWORD` is optional. If it is not set, the seed prints a warning and uses the local development password `Test@1234`.
- **Any other database, or `NODE_ENV=production`**: `SEED_PASSWORD` is required and must be at least 12 characters. Otherwise the seed stops with an error before it changes anything.

Never commit a real `SEED_PASSWORD`. Share the staging password privately with the people who need it.

#### Seeding staging from your laptop

Copy the **External Database URL** from the staging database's page in Render, then run from `api/`:

```bash
DATABASE_URL="<Render External Database URL>" SEED_PASSWORD="<strong password>" npm run seed
```

In PowerShell:

```powershell
$env:DATABASE_URL = "<Render External Database URL>"; $env:SEED_PASSWORD = "<strong password>"; npm run seed
Remove-Item Env:DATABASE_URL, Env:SEED_PASSWORD
```

The values you set on the command line override the ones in `api/.env`. The staging database must already have the latest migrations; to apply them from your laptop, run `npx prisma migrate deploy` with the same `DATABASE_URL`.

Seeded logins (password: `SEED_PASSWORD`, or `Test@1234` on a local database without it):

| Email | Role | Sites |
| ----- | ---- | ----- |
| admin@kovai.test | ADMIN | All 5 |
| yard@kovai.test | YARD_SUPERVISOR | Ukkadam Yard, Kalapatti Yard |
| purchase@kovai.test | PURCHASE | Ukkadam Yard |
| gm@kovai.test | GENERAL_MANAGER | All 5 |
| manager@kovai.test | SHOWROOM_MANAGER | Gandhipuram Showroom, Saibaba Colony Showroom |
| staff@kovai.test | SHOWROOM_STAFF | Gandhipuram Showroom |
| viewer@kovai.test | VIEWER | Singanallur Showroom |
| admin@companyb.test | ADMIN (Demo Company B) | Demo Warehouse |

## 5. Run the API and the web app

Open two terminals.

```powershell
# Terminal 1
cd api
npm run dev
```

```powershell
# Terminal 2
cd web
npm run dev
```

- Web: http://localhost:5173 shows the StockRoom page and the API health result.
- API health: http://localhost:4000/api/v1/health returns `{"status":"ok"}` with HTTP 200 when Postgres and Redis are reachable. Otherwise it returns HTTP 503 with the state of each dependency.

## Ledger API

The stock ledger is append-only: every stock change is a movement, and stock on hand is the sum of movements. Movements can never be edited or deleted; post a `REVERSAL` movement to correct one.

Every route except `/health` and `/auth/login` needs a login token in the `Authorization: Bearer <token>` header. Tokens expire after 12 hours; then log in again.

```bash
# Log in (returns { token, user: { id, name, role, siteIds } })
curl -X POST http://localhost:4000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@kovai.test","password":"Test@1234"}'   # local development password

TOKEN=<token from the login response>

# Search products by part of the name or code (active items, at most 50, sorted by name)
curl "http://localhost:4000/api/v1/products?search=cement" \
  -H "Authorization: Bearer $TOKEN"

# Stock on hand per site and grade
curl "http://localhost:4000/api/v1/stock?productId=<product id>" \
  -H "Authorization: Bearer $TOKEN"

# Record a movement (quantityBase is signed: positive adds, negative removes)
curl -X POST http://localhost:4000/api/v1/movements \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"itemId":"<product id>","siteId":"<site id>","type":"RECEIPT","quantityBase":100,"reference":"PO-1042"}'

# List movements, newest first (itemId, siteId and limit are optional)
curl "http://localhost:4000/api/v1/movements?itemId=<product id>&siteId=<site id>" \
  -H "Authorization: Bearer $TOKEN"
```

Example products response:

```json
[ { "id": "...", "code": "CEM-PPC-50", "name": "Cement PPC 50kg", "baseUnit": "BAG" } ]
```

Example stock response:

```json
{ "productId": "...", "sites": [ { "siteId": "...", "siteName": "Main yard", "good": 75, "seconds": 0, "scrap": 0 } ], "inTransit": 0 }
```

`sites` lists yards and showrooms. `inTransit` is the GOOD stock dispatched but not yet received; the "In transit" site itself is never listed.

| Response | When |
| -------- | ---- |
| 401 `{"error":"Invalid email or password"}` | Login with a wrong email or password, or for an inactive user |
| 401 `{"error":"Unauthenticated"}` | Token missing, invalid or expired, or the user is inactive |
| 404 `{"error":"Not found"}` | The item, site or movement belongs to another company or does not exist |
| 409 `{"error":"Insufficient stock","available":n}` | The movement would take stock in that site and grade below zero |
| 400 `{"error":"Transfer movements must be created through the transfers workflow"}` | `POST /movements` with `TRANSFER_OUT`, `TRANSFER_IN`, `TRANSIT_LOSS`, or the "In transit" site |
| 400 `{"error":"Regrades must be created through the regrades or cutting workflow"}` | `POST /movements` with type `REGRADE` |
| 405 | `PUT`, `PATCH` or `DELETE` on a movement |

## Units and steel

Stock is held in each item's **base unit** (`Item.baseUnit`), to 3 decimals. An item can also allow other units (`ItemUnit`: 1 unit = `factorToBase` x base unit), set per item because conversions differ by brand.

- **Entering a movement.** `POST /api/v1/movements` takes the quantity in exactly one of 3 ways:
  - `quantityBase`: in the base unit.
  - `enteredQuantity` + `enteredUnit`: in any unit the item allows. The API converts it with full precision and rounds to 3 decimals **once**, when it is stored. The entered values are stored too.
  - `weightKg` + `pieces`: steel only, for example a bundle received by weight with a piece count. `quantityBase` = `weightKg`.

  A unit the item does not allow returns 400 `Unit not allowed for this item`.
- **Steel** (`Item.isSteel`, base unit KG). Every movement stores both `pieces` and `weightKg`, signed like `quantityBase`:
  - One bar weighs `kgPerMetre` x standard length. The standard length is the item's `standardLengthM`, or 12 m for TMT and 6 m for pipes (rule 2).
  - Issue by piece (`enteredUnit: "NOS"`): weight = pieces x kg per bar.
  - Issue by kilo: pieces = weight / kg per bar, rounded. If the weight is not within 0.5% of a whole number of bars, the API returns 400 `Weight does not match a whole number of pieces`.
  - Neither kg nor pieces can go below zero (409 `Insufficient stock` / `Insufficient pieces`).
- **Showing stock in a unit.** `GET /api/v1/stock?productId=...&unit=BAG` shows every quantity in that unit, rounded to 3 decimals for display only, and adds `"unit"`. Without `unit` the response is unchanged. Steel items also show `pieces` (GOOD stock) next to `good` in each site.
- **Item units.** `GET /api/v1/products/:id/units` lists the base unit and allowed units with factors; for steel it also gives `kgPerMetre`, `standardLengthM` and `kgPerPiece`. `POST /api/v1/products/:id/units` with `{ "unit": "TONNE", "factorToBase": 20 }` adds a unit (ADMIN or PURCHASE only, otherwise 403).

```bash
# Receive 2 t of TMT 12 mm by weight, with the bar count from the slip
curl -X POST http://localhost:4000/api/v1/movements -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"itemId":"<TMT id>","siteId":"<yard id>","type":"RECEIPT","weightKg":2000,"pieces":188,"reference":"WB-118"}'

# Issue 10 bars (stored as -106.56 kg and -10 pieces)
curl -X POST http://localhost:4000/api/v1/movements -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"itemId":"<TMT id>","siteId":"<yard id>","type":"ISSUE","enteredQuantity":-10,"enteredUnit":"NOS"}'

# Receive cement entered in kg (stored in bags)
curl -X POST http://localhost:4000/api/v1/movements -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"itemId":"<cement id>","siteId":"<yard id>","type":"RECEIPT","enteredQuantity":500,"enteredUnit":"KG"}'

# Stock in bars
curl "http://localhost:4000/api/v1/stock?productId=<TMT id>&unit=NOS" -H "Authorization: Bearer $TOKEN"
```

The seeded TMT weights (0.888 kg/m for 12 mm, 1.58 kg/m for 16 mm) are **placeholders** until the client's standard-weight table arrives.

## Cutting, grades and the seconds/scrap statement

**Grades.** Stock is GOOD, SECONDS or SCRAP. Only GOOD stock is available. Each site in `GET /api/v1/stock` has an `available` field, which always equals `good`. Seconds and scrap are shown separately and are never available to issue or to a showroom (BRD R35).

**Cost.** `RECEIPT` and `OPENING` movements can carry `unitCost`, the cost per base unit (rule 4).

**Cutting** (`POST /api/v1/cuts`, YARD_SUPERVISOR or ADMIN, yard sites only, steel items with `kgPerMetre`):

```json
{ "itemId": "...", "siteId": "<yard>", "fromFullBar": true, "cutLengthsM": [5, 4], "reference": "DS-104" }
```

- Give `fromFullBar: true` or `fromOffcutId`. If the cut lengths add up to more than the source length, it returns 400.
- Each cut piece is issued (`ISSUE`, weight = length x kg/m). For a full bar, the first issue also carries `pieces: -1`.
- The remainder:
  - **At or above the minimum usable length** (1 m for TMT, 0.5 m for pipes; rule 3): it becomes an `AVAILABLE` offcut. Its weight stays in GOOD stock with 0 pieces, because it is no longer a full bar.
  - **Below the minimum**: it is regraded to SCRAP (`REGRADE`, reason `WASTAGE_IN_CUTTING`) and the offcut is recorded as `SCRAPPED`.
- Weight is conserved exactly: source weight = issued weight + remainder weight.
- The response has `source`, `issuedWeightKg`, `remainder`, `offcut` and `movements`.

`GET /api/v1/offcuts?itemId=&siteId=&minLengthM=2` lists `AVAILABLE` offcuts at least that long, shortest first.

**Regrading** (`POST /api/v1/regrades`):

```json
{ "itemId": "...", "siteId": "...", "quantity": 4, "enteredUnit": "BOX", "toGrade": "SECONDS", "reasonCode": "BREAKAGE", "note": "Dropped pallet" }
```

- The allowed moves are GOOD to SECONDS, GOOD to SCRAP, and SECONDS to SCRAP (`fromGrade` defaults to GOOD).
- `reasonCode` is one of `BREAKAGE`, `WASTAGE_IN_CUTTING`, `MISCOUNT`, `FOUND`, `SAMPLE`, `THEFT_SUSPECTED`, `OTHER`. `OTHER` needs a `note`.
- An entry above **20 boxes, 100 kg or Rs 10,000 at average cost** needs an ADMIN. Anyone else gets 403 `Regrading above the limit needs an administrator` (rule 7).
- `POST /api/v1/movements` refuses `REGRADE` (400), so the limit can't be bypassed.

**Statement** (`GET /api/v1/reports/seconds-scrap?date=YYYY-MM-DD`, ADMIN, GENERAL_MANAGER or VIEWER; add `&format=csv` for CSV):

- One row per site, category, item and grade: the SECONDS and SCRAP quantity as at the end of that date (India time; the default is today).
- Value at cost: seconds = quantity x average receipt cost up to that date x 50%; scrap = 0. `valueAtCost` is null if the item has no costed receipt.
- Totals per site and overall.

## For Transfers: how to use postMovements

The transfers module posts its stock changes through `postMovements` in `api/src/modules/ledger/ledger.service.ts`:

```ts
postMovements(
  tx: Prisma.TransactionClient,
  ctx: RequestContext,
  inputs: CreateMovementInput[],
  options?: { allowWorkflowTypes?: boolean },
): Promise<MovementDto[]>
```

- **It runs inside your transaction** and does not open its own. Call it inside `prisma.$transaction`, together with your own writes (the Transfer row and its status), so everything commits or rolls back as one unit.
- **Stock can never go below zero, at any site, the TRANSIT site included.** It locks every affected (company, item, site, grade) bucket in sorted order, re-sums each one, and throws 409 `Insufficient stock` (`{ available }`) if any would go negative. Your whole transaction then rolls back.
- **Everything must belong to `ctx.companyId`**, or it throws 404. The actor is always `ctx.userId`.
- **`TRANSFER_OUT`, `TRANSFER_IN`, `TRANSIT_LOSS` and the TRANSIT site need `{ allowWorkflowTypes: true }`**, or it throws 400. Pass it only from service code, never from anything a request controls. `POST /api/v1/movements` always rejects them.
- **Set `transferId`** on every movement of a transfer. There is no foreign key yet; the Transfer model adds it.
- **`getTransitSite(tx, companyId)`** in `api/src/modules/ledger/transit-site.ts` returns the company's "In transit" site.
- **`Item.yardOnlyTransfer`**: transfers of these items (steel, cement) must start from a `YARD` site. The ledger does not check this; the transfers workflow must.

Example: dispatch 10 bags from a yard.

```ts
import { MovementType } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { postMovements } from '../ledger/ledger.service.js';
import { getTransitSite } from '../ledger/transit-site.js';

const movements = await prisma.$transaction(async (tx) => {
  const transit = await getTransitSite(tx, ctx.companyId);
  const transfer = await tx.transfer.create({ data: { /* ... */ } }); // your model

  return postMovements(
    tx,
    ctx,
    [
      { itemId, siteId: fromYardId, type: MovementType.TRANSFER_OUT, quantityBase: -10, transferId: transfer.id },
      { itemId, siteId: transit.id, type: MovementType.TRANSFER_OUT, quantityBase: 10, transferId: transfer.id },
    ],
    { allowWorkflowTypes: true },
  );
}, { maxWait: 20_000, timeout: 20_000 });
```

Receiving 8 of the 10 moves `-8` off the TRANSIT site and `+8` onto the destination (`TRANSFER_IN`). A shortfall of 2 is booked as `TRANSIT_LOSS` with `-2` on the TRANSIT site. `GET /api/v1/stock` then shows the destination +8 and `inTransit` 0.

## Data loader (client item file)

Loads the client's item file (BRD R38-R40) as a background job and writes a row-by-row report of what was loaded, corrected or left out. The file is confidential: put it in `api/data/` (git-ignored, as is every `*.xlsx`) and never commit it.

The file has one sheet, `ITEMMASTER`, with the header in row 1: `ITEM_NAME, GRP, BRAND, UOM, ALT_UOM, CONV, QTY_GP, QTY_SC, QTY_SN, QTY_UK, QTY_KP, RATE, HSN` (other columns are ignored). The quantity columns load as opening stock (`OPENING`, grade GOOD, `unitCost` = RATE per base unit) into Gandhipuram Showroom, Saibaba Colony Showroom, Singanallur Showroom, Ukkadam Yard and Kalapatti Yard. Nothing is ever posted to "In transit".

**From the command line** (runs the import directly, without the queue, for Kovai Build Mart as `admin@kovai.test`; run `npm run seed` first):

```bash
cd api
npm run import:local -- --dry-run                 # full report totals, writes nothing (not even the run)
npm run import:local                              # loads api/data/KBM_ITEMMASTER_17NOV.xlsx
npm run import:local -- --file OTHER_FILE.xlsx    # another file in api/data/
```

**Through the API** (ADMIN only; 403 for other roles; a run of another company is 404). The API process runs the queue worker on the existing Redis.

```bash
# Start: 202 { "runId": "..." }. "dryRun": true stores the run and its report but no items or stock.
curl -X POST http://localhost:4000/api/v1/imports -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{ "fileName": "KBM_ITEMMASTER_17NOV.xlsx" }'

# Status (QUEUED, RUNNING, DONE, FAILED) and totals
curl http://localhost:4000/api/v1/imports/$RUN_ID -H "Authorization: Bearer $TOKEN"

# Row-by-row report as JSON, or as a CSV download
curl http://localhost:4000/api/v1/imports/$RUN_ID/report -H "Authorization: Bearer $TOKEN"
curl "http://localhost:4000/api/v1/imports/$RUN_ID/report?format=csv" -H "Authorization: Bearer $TOKEN" -o report.csv
```

- `fileName` must be a plain `.xlsx` file name in the data folder (400 for a path; 404 if it is not there). Set `IMPORT_DATA_DIR` to read from another folder.
- Only one run per company can be QUEUED or RUNNING at a time (409 otherwise).
- A run fails (status FAILED, with `error`) if the sheet or a column is missing, a site is missing, or the file changed after the run was started.

**Totals.** `loaded + corrected + skipped = totalRows` (the non-blank data rows). A row is LOADED when nothing needed changing, CORRECTED when it loaded with at least one message, and SKIPPED when nothing was loaded. `stockLinesNotLoaded` counts non-zero stock cells that were not loaded (skipped rows included), and `messageCounts` counts messages by type. Report row numbers are spreadsheet row numbers (the header is row 1).

**Running it again** gives the same report and the same row and message totals. Items are matched by code and updated (`itemsUpdated`), their units upserted, and an opening line whose reference (`import:<itemCode>:<siteName>`) is already in the ledger is not posted again (`movementsExisting`, kept unique by a partial index). So `itemsCreated` and `movementsPosted` are 0 the second time. A dry run's counts are what a real run would do now.

**Rules** (`api/src/modules/loader/rules.ts`; the reasons are in the decision log):

| Field | Rule |
| ----- | ---- |
| Item code | Normalised name + brand + unit, upper case, non-alphanumerics as `-`, at most 40 characters, plus 8 hex characters of a SHA-256 hash, e.g. `VITRIFIED-TILE-600X600-IVORY-ACME-BOX-1A2B3C4D`. The same input always gives the same code |
| ITEM_NAME | Trimmed, spaces collapsed. Blank: row SKIPPED |
| BRAND | Trimmed, upper case |
| UOM | NOS/Nos./NO/PCS/PC = NOS; KG/KGS = KG; BAG/BAGS = BAG; MTR/MTRS/RMT = MTR; MT = tonne; BOX/BOXES = BOX; SQFT/SFT = SQFT; LTR/LTRS/L = LTR; TIN, PKT, COIL, SET kept. Anything else: row SKIPPED |
| Duplicate | Same code as an earlier row: SKIPPED, "Duplicate of row N ...", its stock is not added |
| GRP | Upper case; CEM, STE, TIL/TILE, HAR, FIT, PLU, PAI, ELE map to the full group, and so do HW, SAN, PIP/PIPE. Blank: guessed from the name when exactly one keyword group matches, else UNCATEGORISED |
| Steel | GRP STEEL or TMT in the name: `isSteel`, `yardOnlyTransfer`. A size of 8, 10, 12, 16, 20 or 25 mm in the name sets `kgPerMetre` (0.395, 0.617, 0.888, 1.58, 2.47, 3.85) and `standardLengthM` 12 |
| Cement | GRP CEMENT, or CEMENT/PPC/OPC in the name: `yardOnlyTransfer` |
| HSN | Text, left-padded with zeros to 4 digits. Blank stays blank, with a message |
| RATE | Above 0: opening `unitCost`. 0 or blank: no cost, with a message |
| ALT_UOM, CONV | Kept only if both are given, CONV > 0 and ALT_UOM is a different unit: 1 ALT_UOM = CONV x UOM. When CONV > 1, UOM NOS with ALT_UOM MTR and UOM BOX with ALT_UOM SQFT are read the other way (1 NOS = CONV MTR, 1 BOX = CONV SQFT), so factorToBase = 1/CONV (inferred, with a message) |
| Quantities | Negative, not a number, or a fraction of a count unit (NOS, BAG, BOX, TIN, PKT, SET, COIL): that site is not loaded, the rest of the row is. Other units load to 3 decimals |
| Steel stock | Yard steel (QTY_UK, QTY_KP) is not loaded (open point 5). Showroom steel loads in kg with pieces = kg / bar weight, rounded (a message if not within 0.5%); not loaded if the unit is not KG or the size is unknown |

## API scripts

| Script | What it does |
| ------ | ------------ |
| `npm run dev` | Start the API with `tsx` in watch mode |
| `npm run build` | Compile TypeScript to `dist/` with `tsc` |
| `npm start` | Run the compiled API from `dist/` |
| `npm test` | Run Vitest tests (needs Postgres and Redis running). The tests truncate the Company, Site, User, Item, Movement and import tables in the database `DATABASE_URL` points at |
| `npm run prisma:migrate` | `prisma migrate dev` |
| `npm run seed` | Load sample data. Set `SEED_PASSWORD` for any database that is not on your machine |
| `npm run import:local -- [--dry-run] [--file <name>]` | Import an item file from `api/data/` for Kovai Build Mart, without the queue, and print the totals (see Data loader) |

## Project layout

```
api/
  prisma/schema.prisma   Prisma schema and migrations
  src/index.ts           HTTP server with Socket.io attached
  src/app.ts             Express app (routes under /api/v1)
  src/modules/           Feature modules (auth, orgs, items, ledger, receiving, transfers, counts, loader)
  src/workers/           BullMQ workers (data imports)
  src/cli/               Command-line scripts (import:local)
  data/                  Client data files: git-ignored, never committed
  test/                  Vitest + Supertest tests
web/                     React app (Vite)
docs/decision-log.md     Architecture and product decisions
.github/workflows/ci.yml CI: migrate, test and build on every push and pull request
```
