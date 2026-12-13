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

Edit `api/.env` and set `DATABASE_URL` and `REDIS_URL`. For the Docker services below, the local dev values are:

```
DATABASE_URL=postgresql://stockroom:stockroom@localhost:5432/stockroom
REDIS_URL=redis://localhost:6379
```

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

Login is not built yet. Until it is, every ledger request must send the caller's company and user as headers (see `docs/decision-log.md`). Requests without them get 401.

```bash
COMPANY=<company uuid>
USER=<user uuid in that company>

# Record a movement (quantityBase is signed: positive adds, negative removes)
curl -X POST http://localhost:4000/api/v1/movements \
  -H "Content-Type: application/json" \
  -H "x-company-id: $COMPANY" -H "x-user-id: $USER" \
  -d '{"itemId":"<item uuid>","siteId":"<site uuid>","type":"RECEIPT","quantityBase":100,"reference":"PO-1042"}'

# List movements, newest first (itemId, siteId and limit are optional)
curl "http://localhost:4000/api/v1/movements?itemId=<item uuid>&siteId=<site uuid>" \
  -H "x-company-id: $COMPANY" -H "x-user-id: $USER"

# Stock on hand per site and grade
curl "http://localhost:4000/api/v1/stock?productId=<item uuid>" \
  -H "x-company-id: $COMPANY" -H "x-user-id: $USER"
```

Example stock response:

```json
{ "productId": "...", "sites": [ { "siteId": "...", "siteName": "Main yard", "good": 75, "seconds": 0, "scrap": 0 } ], "inTransit": 0 }
```

| Response | When |
| -------- | ---- |
| 401 | `x-company-id` or `x-user-id` missing, or the user is not in that company |
| 404 `{"error":"Not found"}` | The item, site or movement belongs to another company or does not exist |
| 409 `{"error":"Insufficient stock","available":n}` | The movement would take stock in that site and grade below zero |
| 405 | `PUT`, `PATCH` or `DELETE` on a movement |

## API scripts

| Script | What it does |
| ------ | ------------ |
| `npm run dev` | Start the API with `tsx` in watch mode |
| `npm run build` | Compile TypeScript to `dist/` with `tsc` |
| `npm start` | Run the compiled API from `dist/` |
| `npm test` | Run Vitest tests (needs Postgres and Redis running). The ledger tests truncate the Company, Site, User, Item and Movement tables in the database `DATABASE_URL` points at |
| `npm run prisma:migrate` | `prisma migrate dev` |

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
