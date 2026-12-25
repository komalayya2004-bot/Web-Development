
# StockRoom - Transfer Workflow

**Version:** 1.1
**Owner:** Deep Sawant
**Module:** Transfers
**Milestone:** Week 3
**Status:** Implemented and locally tested
**Date:** 25 December 2026

## 1. Objective

Implement secure, company-scoped stock transfers between
locations using an immutable movement ledger.

## 2. Transfer States

| Status | Description |
|---|---|
| DRAFT | Transfer prepared. No stock movement. |
| DISPATCHED | Stock removed from source and recorded in transit. |
| RECEIVED | Actual received stock added to destination. |

Allowed business workflow:

DRAFT -> DISPATCHED -> RECEIVED

The dispatch endpoint currently creates a DISPATCHED
transfer directly. A separate draft creation endpoint
is not implemented.

Receiving a DRAFT or already RECEIVED transfer is rejected.

## 3. Business Rules

- A transfer may contain multiple item lines.
- All lines share the same source and destination.
- Source and destination must be different.
- Dispatch quantities must be positive.
- Base-unit stock must not become negative.
- Dispatch and receipt require authorized roles and sites.
- Cross-company access returns 404 Not Found.
- Showroom-to-showroom transfers are permitted for godown items.
- Steel and cement may move only from a yard.
- Showrooms do not hold steel.
- Steel transfers record both pieces and weight.
- A transfer cannot be received twice.
- Receipt quantities cannot exceed dispatched quantities.
- Shortfalls require a recorded reason.

## 4. Immutable Ledger Integration

| Operation | Location | Movement type | Quantity |
|---|---|---|---|
| Dispatch | Source | TRANSFER_OUT | Negative |
| Dispatch | Transit | TRANSFER_OUT | Positive |
| Receipt | Transit | TRANSFER_IN | Negative |
| Receipt | Destination | TRANSFER_IN | Positive |
| Confirmed loss | Transit | TRANSIT_LOSS | Negative |

All movements are linked to their transfer.

Status changes and ledger entries are committed within
the same database transaction.

Existing ledger entries are never edited or deleted
by the transfer workflow.

## 5. In-Transit Stock

Transit stock is held at a dedicated company-scoped
virtual transit site.

Transfer retrieval calculates balances directly from
ledger movements grouped by transfer, item and stock grade.

The API distinguishes:

- inTransitQuantity: actual remaining ledger balance.
- travellingQuantity: balance associated with dispatched stock.
- unresolvedQuantity: recorded open shortfall.
- confirmedLossQuantity: approved stock loss.
- transitBalanceConsistent: base-quantity consistency check.

### Example

Assume the source has 100 boxes and the destination
has 50 boxes.

| Stage | Source | Destination | Transit | Open shortfall |
|---|---:|---:|---:|---:|
| Before dispatch | 100 | 50 | 0 | 0 |
| Dispatch 20 | 80 | 50 | 20 | 0 |
| Receive all 20 | 80 | 70 | 0 | 0 |

Alternative partial receipt:

| Stage | Source | Destination | Transit | Open shortfall |
|---|---:|---:|---:|---:|
| Dispatch 20 | 80 | 50 | 20 | 0 |
| Receive 18 | 80 | 68 | 2 | 2 |
| GM confirms loss | 80 | 68 | 0 | 0 |

The original dispatched and received quantities
remain unchanged after discrepancy closure.

## 6. Transfer Discrepancies

- Dispatched and actual received quantities are recorded separately.
- Receipt shortfalls create an OPEN discrepancy.
- The receiving in-charge records the discrepancy reason.
- Only an active General Manager of the company can close it.
- Closure records the approver, timestamp and reason.
- Confirmed losses create a separate immutable ledger movement.
- Original transfer quantities remain unchanged.
- Steel weight differences above 0.5% require a supervisor note.
- Duplicate discrepancy closure is rejected.
- Loss accounting is isolated to the relevant transfer.
- Missing stock is not silently added to destination stock.

## 7. API Endpoints

### Required endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| POST | /api/v1/transfers | Dispatch stock |
| POST | /api/v1/transfers/{id}/receive | Receive stock |
| GET | /api/v1/stock?productId={id} | Stock including transit |

### Additional implemented endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| GET | /api/v1/transfers | List transfers |
| GET | /api/v1/transfers/{id} | Transfer details |
| GET | /api/v1/transfers/discrepancies | List discrepancies |
| POST | /api/v1/transfers/discrepancies/{id}/close | GM closure |

### Retrieval filters

Transfer list:

- status
- sourceSiteId
- destinationSiteId
- itemId
- limit
- offset

Discrepancy list:

- status
- transferId
- itemId
- limit
- offset

Pagination defaults to 50 records, with a maximum
of 100 records per request and maximum offset of 100000.

Transfer records are sorted newest first.

Retrieval quantities use decimal strings with three
decimal places to preserve precision.

The existing stock endpoint returns numeric quantities.

### HTTP response codes

| Code | Meaning |
|---|---|
| 200 | Successful retrieval, receipt or closure |
| 201 | Successful dispatch |
| 400 | Invalid request or quantity |
| 401 | Missing or invalid authentication |
| 403 | Insufficient permissions |
| 404 | Missing or inaccessible resource |
| 409 | Illegal state transition or stock conflict |

## 8. Concurrency and Security

- Every transfer API request requires authentication.
- Queries are scoped to the authenticated company.
- Related company records are checked during retrieval.
- Dispatch and receipt validate role and site assignment.
- Shared ledger locks protect concurrent base-unit stock updates.
- Transfer-specific locks serialize receipt and closure.
- Duplicate receipt and closure are rejected.
- Multi-item operations use atomic database transactions.
- Direct posting of transfer-specific movement types
  through the generic movement endpoint is rejected.
- Retrieval uses RepeatableRead database transactions.
- Related user responses exclude passwords, password
  hashes, email addresses and authentication tokens.
- Retrieval does not create or modify ledger movements.

## 9. Week 3 Acceptance Criteria

| Requirement | Local result |
|---|---|
| Dispatch reduces source stock | PASS |
| Dispatched stock appears in transit | PASS |
| Receipt increases destination stock | PASS |
| Full receipt clears transit stock | PASS |
| Receipt before dispatch is rejected by API | PASS |
| Duplicate receipt is rejected | PASS |
| Insufficient stock is rejected | PASS |
| Multi-item operations are atomic | PASS |
| Shortfalls remain visible until closure | PASS |
| Unauthorized operations are rejected | PASS |
| Cross-company retrieval is prevented | PASS |

## 10. Automated Test Results

Test date: 25 December 2026

Environment: Isolated local PostgreSQL and Redis
test environment.

| Test suite | Passed |
|---|---:|
| Transfer schema validation | 22 |
| Transfer dispatch | 15 |
| Transfer receipt | 18 |
| Transfer discrepancy closure | 20 |
| Transfer HTTP API | 15 |
| Ledger API | 12 |
| Authentication and products | 10 |
| Ledger workflow | 8 |
| Health endpoint | 1 |
| Total | 121 |

- TypeScript build: PASS
- Test files: 9/9 passed
- Automated tests: 121/121 passed
- Transfer-specific tests: 90/90 passed
- Failed tests: 0
- Full test duration: 32.39 seconds

These results apply to the tested local feature branch
before synchronization with subsequent team changes.

## 11. Known Limitations and Follow-up Work

- Project reservation protection and automatic expiry
  require integration with the reservation feature.
- Item-specific unit conversions require integration
  with Item Master. Current transfers use base units.
- Independent steel piece and weight reconciliation
  requires additional validation and integration.
- Transit consistency indicators currently validate
  base quantities, not all secondary dimensions.
- Generic ledger reversal restrictions for transfer-linked
  movements require further coordination.
- Supervisor note authorship requires stronger
  independent verification.
- A separate sender-raised discrepancy workflow
  is not implemented.
- A dedicated post-insert discrepancy closure rollback
  test remains outstanding.
- Dispatch request idempotency is not implemented.
- Frontend transfer screens are not implemented.
  Transit visibility is available through the API.
- Final integration with the latest team changes,
  CI verification and staging deployment remain pending.

The December core requirements take priority over
the reservation change request.

## 12. Implementation Files

- api/prisma/schema.prisma
- api/prisma/migrations/20261220172605_transfers/migration.sql
- api/src/modules/transfers/transfers.schemas.ts
- api/src/modules/transfers/transfers.service.ts
- api/src/modules/transfers/transfers.read.service.ts
- api/src/modules/transfers/transfers.routes.ts
- api/src/app.ts
- api/test/transfers.schemas.test.ts
- api/test/transfers.dispatch.test.ts
- api/test/transfers.receive.test.ts
- api/test/transfers.discrepancy.test.ts
- api/test/transfers.api.test.ts
- docs/transfer-workflow.md
