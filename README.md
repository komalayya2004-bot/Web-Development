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
| 405 | `PUT`, `PATCH` or `DELETE` on a movement |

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

## API scripts

| Script | What it does |
| ------ | ------------ |
| `npm run dev` | Start the API with `tsx` in watch mode |
| `npm run build` | Compile TypeScript to `dist/` with `tsc` |
| `npm start` | Run the compiled API from `dist/` |
| `npm test` | Run Vitest tests (needs Postgres and Redis running). The ledger tests truncate the Company, Site, User, Item and Movement tables in the database `DATABASE_URL` points at |
| `npm run prisma:migrate` | `prisma migrate dev` |
| `npm run seed` | Load sample data. Set `SEED_PASSWORD` for any database that is not on your machine |

## Project layout

```
api/
  prisma/schema.prisma   Prisma schema and migrations
  src/index.ts           HTTP server with Socket.io attached
  src/app.ts             Express app (routes under /api/v1)
  src/modules/           Feature modules (auth, orgs, items, ledger, receiving, transfers, counts, loader)
  src/workers/           BullMQ workers
  test/                  Vitest + Supertest tests
web/                     React app (Vite)
docs/decision-log.md     Architecture and product decisions
.github/workflows/ci.yml CI: migrate, test and build on every push and pull request
```
