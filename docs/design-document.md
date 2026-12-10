# StockRoom — Technical Design Document

**Internal – project design**

**Task 4 | Release 1.0 | Draft v0.2 | 10 December 2026**

**Document status:** Team reviewed, pending mentor/client approval

**Team:** Team 3

**Prepared by:** Deep Ankush Sawant

**Scope:** Company-scoped database schema and immutable stock movement ledger

**Database:** PostgreSQL

**Figma design:** [View StockRoom Technical Design](https://www.figma.com/board/1ElhVYVFuF3Y2LeUEkpiCj/StockRoom-%E2%80%93-Technical-System-Design?node-id=0-1&t=dsvXYacT4mNNvXwg-1)

Stock Control System for a multi-site inventory business.

Prepared for the LogicVeda Technologies internship project team.

Basis: project requirements and team design review.



### Document control

| Field | Status |
| --- | --- |
| Owner | Task 4 owner / project team |
| Review | Backend, database and frontend contributors |
| Approval | Mentor approval pending |
| Change history | 0.1 — initial proposed design; 0.2 — team feedback, FigJam alignment, fixed API addresses, workflow rules and revised proposed targets |

All implementation choices below are proposals unless explicitly identified as BRD requirements. No implementation or acceptance test is claimed complete.

## 1. Scope and architecture

BRD §§2–7, Annexure A. Centralise inventory across multiple sites. Support multiple units, auditable changes and company isolation.

In scope: users/sites, item master, receiving, transfers, delivery-slip issues, counts, cutting, grading, opening stock import, stock history and two printed documents. Out of scope: customer orders, billing, credit, supplier payments, truck scheduling/charges and automatic weighbridge integration.

### Mandatory stack and proposed architecture

| Layer | Responsibility |
| --- | --- |
| React 18 + TypeScript | Role-aware screens, forms, stock lookup |
| Node.js 22 + TypeScript | REST API; proposed Express modular monolith (NestJS also allowed) |
| PostgreSQL + Prisma | Authoritative data, transactions, constraints |
| Redis + BullMQ | Import jobs, retryable background tasks |
| Socket.io | Company-scoped stock notifications |
| Docker / GitHub Actions / Render | Local services, CI and hosted deployment |

Architecture: Browser → HTTPS REST API → domain services → Prisma → PostgreSQL. API → Redis/BullMQ → worker → PostgreSQL. After commit, outbox worker → Socket.io → authorised browser → fresh stock query. Redis is not the stock source of truth.

### Design principles

One repository; reviewed pull requests; automated tests/build; decision log. Prefer a modular monolith for the short internship. Framework choice and repository layout require team confirmation.

## 2. Logical data model

Proposed relational schema. Every tenant-owned table includes company_id and a composite unique key (company_id, id); references include company_id. PK = primary key; FK = foreign key. All quantities use decimal arithmetic.

| Entity | Key fields beyond id/company_id |
| --- | --- |
| Company | name, active |
| Site / Location | site code, type, active; location.site_id, rack/bay |
| User / UserSite | email, password_hash, role, active; user_id, site_id |
| Product / ProductUnit | code, name, category, brand, grade/size, HSN text, base unit, active, standard length; unit, factor, version |
| Supplier / PO / PO line | supplier name; supplier_id, site_id, status; product_id, ordered base qty, unit |
| Receipt / ReceiptLine / Lot | PO reference, slip, gross/tare/net, invoice weight; PO line, qty, pieces; receipt line, unit cost |
| Transfer / TransferLine | source/destination, truck, driver, status, weights, slip, shortfall reason; product, dispatched/received qty, pieces |
| StockCount / CountLine | site, location, status, counter, approver; product, grade, snapshot, observed qty, reason |
| Cut / Offcut | source lot, length, issued pieces, scrap; product, location, length, lot, status |
| Regrade / Issue | grade change, quantity, reason, approval; delivery slip, site, product, quantity |
| Movement / Balance | See ledger design; lot, grade, bucket, quantity, pieces |
| ImportBatch / ImportRow / Outbox | file hash, row number, outcome, reason; event payload, delivery state |

Supporting records: movement group, lot allocations, approval history and idempotency keys. Inactive master records remain referenced.

## 3. Relationships and company isolation

### Logical ER relationship map

Company 1 → many Sites, Users, Products, Suppliers and business records.

User many ↔ many Site through UserSite. Site 1 → many Locations. Product 1 → many ProductUnits. Supplier 1 → many PO → many PO lines → many ReceiptLines → Lots.

Transfer 1 → many TransferLines; each transfer references two Sites. StockCount 1 → many CountLines. Product / Site / Lot 1 → many Movements and Balances. Cut 1 → many Offcuts. MovementGroup 1 → many Movements. ImportBatch 1 → many ImportRows.

### Tenant enforcement (R1–R4, Annexure A.2)

Resolve company and user from authenticated session, never trust a company ID supplied in a request. Scope all queries, joins, writes, exports, worker jobs and socket subscriptions to that company. Composite foreign keys prevent cross-company relationships. Unique product code and site code are per company.

A request for a foreign company record returns 404, even if the ID exists. Same-company stock visibility spans all company sites; mutations require assigned site and permitted role. Transfer dispatch checks source permission; receive checks destination permission.

Use a restricted application database role, central tenant-aware repositories and automated cross-tenant tests. Consider PostgreSQL row-level security as defence in depth after verifying Prisma transaction context; do not rely on it until tested.

### Authentication

Propose hashed passwords using Argon2id, secure HTTP-only session cookies, CSRF protection, TLS, login rate limits and session invalidation on deactivation. Recheck active user and role on each protected request. Never log passwords or tokens.

## 4. Immutable movement ledger

BRD R9–R13, R27–R28 and §11. The movement ledger is the permanent source of stock history. A balance table is a transactional projection, not an independently editable stock field.

| Movement field | Purpose |
| --- | --- |
| id, company_id, group_id | Identity and atomic business event |
| product_id, site_id, location_id, lot_id | Item and stock provenance |
| bucket, grade | On-hand or transit; Good, Seconds, Scrap |
| delta_base, delta_pieces | Signed decimal base quantity; steel piece count |
| entered_qty, unit, factor | Original input and conversion snapshot |
| type, reason, source_ref | Business event and audit trail |
| actor_id, posted_at, sequence | Who, when and deterministic order |
| reversal_of, idempotency_key | Correction link and duplicate protection |

### Atomic posting algorithm

1. Authenticate, authorise and validate request and idempotency key. 2. Start PostgreSQL transaction; lock affected business rows and balance rows in deterministic order (create missing balance rows safely). 3. Recheck quantities, approval and state; reject negative resulting stock or pieces. 4. Insert movement group and entries, update balances, record workflow state and outbox in the same transaction. 5. Commit; notify clients only after commit. Retry transient serialization/deadlock errors with bounded retries.

Database CHECK constraints prevent negative balance; deny UPDATE/DELETE on movement records to application role and use a database trigger as defence in depth. Corrections append linked inverse entries, subject to current stock and approval. Reconcile balances against summed ledger entries.

### Example: cement bags

| Event | Site delta | Balance |
| --- | --- | --- |
| Opening | +100 | 100 |
| Receipt | +50 | 150 |
| Issue | −20 | 130 |
| Reversal | +20 | 150 |

Stock is stored in the base unit to three decimal places; unit conversions must not introduce rounding drift. Use NUMERIC(18,3) for base stock and higher precision for conversion factors; reject unrepresentable quantities or apply an approved residual allocation policy. Never repeatedly round display quantities back into stock.

## 5. Inventory workflows

### Receiving and issues (R14–R17, R27–R29)

Create supplier PO and lines; receive partial quantities against locked PO line; reject cumulative receipt above ordered quantity. For weighed items capture slip, gross, tare, net = gross − tare and invoice weight; flag absolute difference above 0.5% for Purchase. Post receipt lot and movement. Record steel pieces and weight. Issue against typed delivery slip; allocate eligible Good lots, validate available quantity and post negative movement. Proposed FIFO lot selection requires agreement.

### Transfers (R18–R22, R30)

Dispatch: lock source stock, create transfer and move quantity from on-hand to transfer-specific transit bucket. In-transit stock is unavailable at both source and destination until receipt. Receive: lock transfer, reject duplicate receive, record actual arrival, move received quantity from transit to destination. Retain shortfall in transit discrepancy until authorised closure with reason and ledger adjustment. Steel weight difference above 0.5% requires yard supervisor note before closure. Store requests are should-have; direct showroom transfers await client decision.

### Counts (R23–R26)

Create count by rack/bay or group; store expected snapshot and ledger sequence server-side, never expose expected quantity to counter. Record observed quantity and reason. Permit concurrent sales by recording count observation time and reconciling intervening movements before approval; if timing is ambiguous require recount. Approval locks count and balance, computes validated adjustment once. Up to 0.5% manager/supervisor; above administrator. Zero expected with nonzero observed routes to admin (proposed).

### Adjustment reasons

Breakage, wastage in cutting, miscount, found, sample, theft suspected, other (note required). All adjustments retain actor, reason and approval.

## 6. Units, cutting and damaged stock

### Units and steel (R27–R30)

Store item-specific conversion to base unit and version it. Keep original entered unit and factor on each movement. For steel maintain piece count and weight; do not infer piece counts from rounded weight. Capture measured weight and approved standard weight separately; reconciliation policy awaits client answer.

### Cutting and offcuts (R31–R34)

Select actual bar/pipe or existing offcut and lot; validate requested lengths. Standard lengths: 12 m steel, 6 m pipe unless overridden. Atomically consume source, issue cut pieces, create remaining offcut with item, length, yard location and lot; below 1 m steel or 0.5 m pipe becomes scrap. Track cutting wastage explicitly and conserve base quantity and length; steel weight allocation uses approved weight policy. Search offcuts by minimum length; optional suggestion is could-have.

### Regrading (R35–R37)

Good → Seconds or Scrap requires reason. Above 20 boxes, 100 kg or ₹10,000 original cost per entry requires administrator approval. Convert to relevant threshold unit with approved factors; if unknown, hold for review. Pending requests do not alter stock. On approval, atomically debit Good and credit destination grade, preserving receipt lot cost. Seconds valued at 50% and scrap at zero until Accounts changes policy.

Showroom availability and issue validation must exclude Seconds and Scrap across every endpoint, report and socket refresh. Historical statements reconstruct grade stock as of chosen date from movements, including later disposal or transfers only when they occurred before cutoff.

### Printed documents (BRD §9)

A4 yard transfer note: number/date, from/to, truck/driver, item/unit/quantity, steel pieces and weight, weighbridge slip, loaded by, receiver signature space. A4 seconds/scrap statement: site, category, item, grade, quantity, unit, cost value, reason, approved by, site totals. Exact print format requires authorised review.

## 7. Data loading and reconciliation

BRD §8, R38–R40, Annexure B. Source: locally supplied item-master workbook; no client workbook or real rows are included in this repository. Actual workbook not inspected; rules below require client agreement before posting.

| Source issue | Proposed handling |
| --- | --- |
| ITEM_NAME / GRP / BRAND | Preserve raw values; approved normalisation dictionary; review possible duplicates, blank groups and brand aliases. |
| UOM / ALT_UOM / CONV | Standardise NOS/Nos./PCS and KGS/KG using approved aliases; confirm factor direction and item-specific conversion; quarantine ambiguous units. |
| Site quantity columns | Map to configured sites; reject negative or untrusted quantities; no silent zeroing. Confirm yard kg vs bundles. |
| RATE | Flag zero/blank and confirm valuation; do not invent costs. |
| HSN / SUPP | Keep HSN as text; flag missing/lost leading zeros; approved supplier alias mapping. |

The loader reads the workbook from an authorised local path or restricted upload. Never commit the client workbook, BRD PDF, real data rows or generated client reports to Git.

### Import pipeline

Upload to restricted staging → hash file → parse and preserve row numbers/raw values → validate and normalise → review correction/duplicate decisions → approve → post item and opening movements in transactions → export row report. Use unique company/file hash/row and stable approved product/site opening keys; repeated same file must not duplicate stock. Resume interrupted jobs idempotently. Changed files require explicit reconciliation, not a second opening balance.

Each row has one outcome: loaded as is, loaded with correction, or left out with reason. Record per-site exceptions and original/corrected values. Agree partial-row handling with client before loading. Totals of the three outcomes must equal the input row count. Run dry-run, compare site totals and sample items with Accounts; retain report and approval.

Illustrative row report only (not actual results): 700 loaded as is + 200 corrected + 100 left out = 1,000 synthetic rows. Each source row receives exactly one final outcome. Real numbers will replace these illustrative figures after the first data load.

## 8. API and permissions

Nine mandatory fixed endpoints from Annexure A.3 (page 13), used for automated testing; request/response schemas and additional endpoints are proposed and must be agreed with the team/platform tests.

| Method / full path | Purpose |
| --- | --- |
| POST /api/v1/auth/login | Authenticate |
| GET /api/v1/products?search= | Search name, size, code |
| GET /api/v1/stock?productId= | Site stock and in-transit; chosen unit |
| POST /api/v1/receipts | Receive against PO line |
| POST /api/v1/transfers | Dispatch |
| POST /api/v1/transfers/{id}/receive | Receive once |
| POST /api/v1/counts | Create count |
| POST /api/v1/counts/{id}/approve | Approve adjustment |
| GET /api/v1/health | Health check |

Additional proposed routes: /products/{id}/units, /purchase-orders, /issues, /cuts, /offcuts, /regrades, /movements, /reports, /imports and /users. Use JSON decimal strings, pagination, validation errors, idempotency keys for stock writes; 401 unauthenticated, 403 same-company forbidden, 404 absent/foreign, 409 conflict, 422 invalid business input.

### Role policy (BRD §6; detailed matrix to confirm)

Administrator: users/sites/settings and large approvals. Yard Supervisor: receiving, cutting, dispatch, counts and permitted approvals. Purchase: items, units, POs and weight flags. Showroom Manager: transfer receipt, stock requests and permitted count approvals. Showroom Staff: lookup, delivery-slip issue and count. Viewer: read-only. Server enforces every action and assigned site; UI visibility is not security.

## 9. Frontend, deployment and targets

### Frontend and live updates

React pages: login, dashboard, item master, site stock, PO/receiving, issue, transfer, counts, cutting/offcuts, regrading, ledger/reports, administration/import. Shared API client, typed DTOs, reusable forms and tables; loading/error/empty states. Yard UI uses large numbers and short labels; Tamil scope pending. On network failure preserve draft inputs, do not claim stock posted; retry with same idempotency key. Socket events invalidate stock queries; reconnect refetches authoritative state.

### Deployment and recovery

Repository layout: web/, api/, docs/; proposed compose.yaml and .github/workflows/ for local services and CI. Docker Compose local PostgreSQL/Redis; Render web/API/worker with PostgreSQL and Redis-compatible service; confirm plan supports persistent workers and sockets. CI runs lint, typecheck, tests, build and dependency/security scan. Secrets via environment; migrations reviewed; staging before production. Back up database and demonstrate isolated restore, verify ledger totals.

### Proposed measurable targets (client approval required)

| Measure | Target / verification |
| --- | --- |
| Item search | p95 < 1 s API, ≤ 2 s UI on agreed yard network |
| Live update | p95 < 3 s after commit on connected clients |
| Concurrency | 60 concurrent users; 50 simultaneous same-item entries reconcile |
| Import | 6,500 synthetic test rows < 5 min excluding human review |
| Integrity | Zero cross-company leakage, duplicate movements on retry or negative balances in acceptance tests. |
| Recovery | Daily backup; proposed RPO 24 h, RTO 2 h; demonstrate restore |
| Usability | Yard user completes receipt and lookup unaided in agreed walkthrough |

## 10. Verification and acceptance

Test plan derived from BRD §12. No results claimed. Use isolated test database, two companies and role/site fixtures.

| Acceptance case | Expected result |
| --- | --- |
| 1 Tenant isolation | Foreign IDs return 404; no leaks in lists, reports, sockets or jobs. |
| 2 Grade availability | Seconds/Scrap never available to showroom. |
| 3 Concurrent writes | 50 simultaneous entries; accepted deltas reconcile; no negatives. |
| 4 Steel lifecycle | Receive 2 tonnes 12 mm bar, issue by piece/kg, cut 3 bars; weight/pieces/offcuts reconcile. |
| 5 Over-receipt | Rejected; no ledger or balance change. |
| 6 Duplicate receive | Second receipt rejected or idempotently replayed; no double credit. |
| 7 Import repeat | Same result twice; row report totals the input row count. |
| 8 Historical grade report | Chosen date matches hand count. |
| 9 Approval limits | Manager cannot approve large count variance. |
| 10 Client walkthrough | Five client scenarios pass; each member explains own work and makes small change. |

Additional tests: conversion precision, threshold boundaries, rollback, reversals, blind count response, permissions, duplicate requests, reconnect, printed A4 formats, backup restore and security scans. Unit tests cover rules; integration tests cover PostgreSQL transactions; end-to-end tests cover workflows.

## 11. Risks, decisions and approval

| Risk / unresolved point | Action |
| --- | --- |
| Steel weight policy; yard kg/bundles | Obtain authorised stakeholders confirmation; block ambiguous stock import. |
| Direct store transfers; no weighbridge | Confirm with authorised stakeholders; do not assume policy. |
| Tile coverage; Tamil labels | Confirm with authorised stakeholders; record answer. |
| Data quality / receipt costs | Dry-run, row report, Accounts approval; confirm opening lot valuation. |
| Concurrency / duplicate writes | Locking, constraints, idempotency and load tests. |
| Late milestones / integration readiness | Project skeleton merged into main; verify working slice and remaining milestones. |
| Unstable yard internet | Safe retries with idempotency keys; reconnect and refresh committed balances. |
| Cross-company leakage | Authenticated tenant scope, composite foreign keys and isolation tests. |
| Missing formats / hosting details | Confirm print requirements and Render service plan through authorised channels. |

Milestones and reporting commitments are tracked in the authorised Team Workspace. Actual completion is unverified.

Decision log: D01 Express vs NestJS; D02 tenant keys/RLS; D03 ledger locking and decimal policy; D04 FIFO and steel allocation; D05 count timing; D06 import identity and partial rows; D07 API contracts and targets. All proposed, pending review.

Release deliverables: tagged source, live URL/test login per role, row report, design document, release note, one-page staff guide, test/security scan results and demo video ≤8 min.

| Approval role | Name / date / status |
| --- | --- |
| Backend/database reviewer | Pending |
| Team reviewer | Pending |
| Mentor | Pending |
| Client agreement on targets/import rules | Pending |

Source: project requirements and team design review. Client answers and workspace files must be incorporated before final approval.

## Appendix C — FigJam review board (v0.2)

1. System architecture: React frontend, Node backend, PostgreSQL source of truth; background jobs and post-commit notifications.
2. Database ER: company-owned entities and workflow relationships; item units, steel quantities, grades and offcuts.
3. Company scope: authenticated tenant context, role and site permissions, composite foreign keys.
4. Immutable ledger: append-only signed movements, authorised reversals and audit history.
5. Concurrency: transactional validation, locking and balance updates.
6. Data loading: validate, dry-run, approve, import idempotently and account for all input rows.
7. Measurable targets: proposed search under 1 s, live update under 3 s and import under 5 min, subject to agreed test conditions.
8. Inventory business rules: item-specific conversions, steel pieces and weight, Good/Seconds/Scrap and length-tracked offcuts.
9. Risks: unresolved client decisions, data quality, security, concurrency and connectivity mitigations.
10. Fixed API addresses: nine mandatory routes listed in section 8.
11. Inventory workflow rules: partial receiving, over-receipt rejection, weight variance flags, in-transit stock, duplicate receipt prevention and blind count approval thresholds (section 5).

Board link: shared separately through the authorised Team Workspace; not published here. All diagram version labels have been updated to v0.2, as reported by the Task 4 owner. Authentication remains a proposed secure session-cookie design; the board owner reports that unconfirmed JWT labels have been corrected. The revised targets are proposals, not measured results.
