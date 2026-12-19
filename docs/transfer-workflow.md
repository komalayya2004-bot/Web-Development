# StockRoom â€” Transfer Workflow

**Version:** 1.0
**Owner:** Deep Sawant
**Module:** Transfers
**Status:** Design proposed

## 1. Objective

Implement secure, company-scoped stock transfers between locations using an immutable movement ledger.

## 2. Transfer States

| Status | Description |
|---|---|
| DRAFT | Transfer prepared. No stock movement. |
| DISPATCHED | Stock removed from the source and recorded as in transit. |
| RECEIVED | Actual received stock added to the destination. |

Allowed transitions:

DRAFT â†’ DISPATCHED â†’ RECEIVED

All other status transitions must be rejected.

## 3. Business Rules

- A transfer may contain multiple item lines.
- All lines must share the same source and destination.
- Source and destination must be different.
- Dispatch quantities must be positive.
- Stock must not become negative.
- Users may perform operations only at authorized sites.
- Cross-company access must return Not Found.
- Showroom-to-showroom transfers are permitted for godown items.
- Steel and cement may move only from a yard.
- Showrooms do not hold steel.
- Steel quantities must preserve both pieces and weight.
- A transfer cannot be received twice.

## 4. Ledger Integration

Dispatch creates negative TRANSFER_OUT movements at the source.

Receiving creates positive TRANSFER_IN movements at the destination using actual received quantities.

Status changes and ledger entries must be committed within the same database transaction.

Existing ledger entries must never be edited or deleted.

## 5. In-Transit Stock

Dispatched stock must appear separately from source and destination stock.

A completed receipt removes the shipment from physical in-transit stock. Any missing quantity remains visible as an unresolved discrepancy.

## 6. Transfer Discrepancies

- Record dispatched and actual received quantities separately.
- A shortfall requires a reason.
- Sending or receiving in-charge may raise a discrepancy.
- Only the designated General Manager may close it.
- Closure records the responsible user, timestamp and reason.
- Confirmed losses require a separate approved ledger adjustment.
- Original transfer quantities must remain unchanged.
- Steel weight differences above 0.5% require a yard supervisor's note before closure.
- Loss accounting must prevent duplicate stock deductions.

## 7. Mandatory API Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| POST | /api/v1/transfers | Dispatch |
| POST | /api/v1/transfers/{id}/receive | Receive |
| GET | /api/v1/stock?productId= | Stock including in-transit |

Additional draft, listing and discrepancy endpoints will be defined during implementation.

## 8. Concurrency and Security

- Authenticate every request.
- Validate company, role and site permissions.
- Serialize concurrent stock operations using ledger locks.
- Prevent duplicate dispatch and receipt.
- Reject direct ledger operations that bypass transfer validation.
- Roll back the entire operation if any item line fails.

## 9. Acceptance Criteria

- Successful dispatch reduces source stock.
- Dispatched stock appears in transit.
- Successful receipt increases destination stock.
- Full receipt clears in-transit stock.
- Receiving an undispatched transfer is rejected.
- Duplicate receipt is rejected.
- Insufficient stock is rejected.
- Multiple item lines are processed atomically.
- Shortfalls remain visible until authorized closure.
- Unauthorized operations are rejected.

## 10. Dependencies and Open Design Decisions

- Site classification from the Organisation module.
- Unit conversion and product classification from Item Master.
- Shared ledger transaction support.
- General Manager-specific authorization.
- Approved loss adjustment accounting without double deduction.
- Integration with project reservations if CR-01 proceeds.
- Disposable local database for automated testing.

The original release requirements take priority over the reservation change request.
