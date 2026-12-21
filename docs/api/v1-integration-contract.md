# API v1 Integration Contract: Stock Snapshots & Warehouse Receipts
## 1. Versioning & Compatibility Decision (`/api/v1`)
- **URL Prefix:** All v1 integration endpoints live under **`/api/v1`** (`POST /api/v1/stock-snapshots`, `POST /api/v1/warehouse-receipts`).
- **Canonical Schema Source:** Fastify-compatible JSON Schemas live in `src/contracts/v1/schemas.ts`.
- **Compatibility Decision:**
  - **Immutable Meaning of `/api/v1` Fields:** Existing field names, types, units, and semantics (`sourceMessageId`, `sourceVersion`, `supplierId`, `externalReceiptRef`, `reportedQuantity`, `receivedQuantity`, `submittedAt`, `receivedAt`) will **never** change meaning in place.
  - **Non-Breaking Evolutions in `/api/v1`:** Adding optional request properties, new response properties, or new endpoints without altering existing required fields or status behavior.
  - **Introducing `/api/v2` for Breaking Changes:** Removing/renaming fields, adding new required fields or headers, narrowing quantity bounds, or altering deduplication semantics requires a new `/api/v2` URL prefix while `/api/v1` remains unchanged.
## 2. Syntactic HTTP-Boundary Validation vs. Persisted-Data Business Checks
- **Stage 1 — Active HTTP Boundary (`src/contracts/v1/schemas.ts` & `src/routes/v1/exchange.ts`):** Enforces `Content-Type: application/json` (`415 Unsupported Media Type`), required `Idempotency-Key` header, required body fields, integer types, quantity bounds (`reportedQuantity >= 0`, `receivedQuantity >= 1`), ISO-8601 `date-time`, and `additionalProperties: false` (`400 Bad Request`).
- **Stage 2 — Planned Persisted-Data Business Checks:** Duplicate `Idempotency-Key` replay (`200 OK`), conflicting payload detection (`409 Conflict`), supplier/product existence (`404 Not Found`), and active supplier-product membership (`422 Unprocessable Entity`) will be enforced once PostgreSQL persistence is wired.
## 3. Persistence Boundary (`POSTGRES` for Stock Snapshots; Fail-Safe `503` When Unconfigured)
> **Durable Stock Snapshot Persistence:** `POST /api/v1/stock-snapshots` requires a configured PostgreSQL persistence boundary (`PostgresExchangePersistence`). When PostgreSQL is configured, accepted snapshots and `idempotency_records` are committed atomically and returned with `"persisted": true` and `"persistenceMode": "POSTGRES"`. When PostgreSQL is not configured, `POST /api/v1/stock-snapshots` fails safely with `503 Service Unavailable` (`DEPENDENCY_UNAVAILABLE`) rather than returning a non-persisted placeholder acceptance. (`POST /api/v1/warehouse-receipts` remains `CONTRACT_PLACEHOLDER` until the receipt persistence sprint.)
### 3.1 `POST /api/v1/stock-snapshots` (Producers: Supplier Integrations / Producer ERPs)
- **Headers:** `Content-Type: application/json`, `Idempotency-Key: <1..128 non-blank characters>`
- **Body Fields:** `sourceMessageId`, `sourceVersion`, `supplierId`, `warehouseId`, `sku`, `unit`, `reportedQuantity` (`integer >= 0`), `submittedAt` (`date-time`).
- **Configured PostgreSQL Response (`201 Created` / `200 OK`, `persisted: true`):** Returns `snapshotId`, all stored request fields including `sourceMessageId`, `status: "PENDING_RECEIPT"`, `persisted: true`, `persistenceMode: "POSTGRES"`, and `createdAt`.
- **Unconfigured Storage Response (`503 Service Unavailable`):** Returns `{ "error": { "code": "DEPENDENCY_UNAVAILABLE", "message": "Service dependency unavailable" } }`.
### 3.2 `POST /api/v1/warehouse-receipts` (Producers: Warehouse Management Systems / Dock Operators)
- **Headers:** `Content-Type: application/json`, `Idempotency-Key: <non-empty string>`
- **Body Fields:** `sourceMessageId`, `supplierId`, `externalReceiptRef`, `warehouseId`, `snapshotId`, `sku`, `unit`, `receivedQuantity` (`positive integer >= 1`), `receivedAt` (`date-time`).
- **Placeholder Response (`201 Created`, `persisted: false`):** Returns `receiptId`, all echoed request fields, nested `reconciliation` (`reconciliationId`, `reportedQuantity`, `receivedQuantity`, `varianceQuantity`, `status`), `persisted: false`, `persistenceMode: "CONTRACT_PLACEHOLDER"`, and `createdAt`.
## 4. Standard Error Envelope & HTTP Status Codes
    {
      "error": {
        "code": "UNSUPPORTED_MEDIA_TYPE",
        "message": "Unsupported Media Type: expected application/json"
      }
    }
| HTTP Status | Stage | Error Code | Meaning |
| :--- | :--- | :--- | :--- |
| **`201 Created`** | **Current Placeholder** (`persisted: false`) | — | Request passed HTTP validation and returned a non-persisted contract placeholder (`CONTRACT_PLACEHOLDER`); does not save records yet. |
| **`200 OK`** | **Future Persisted Retry** | — | Reserved for idempotent retry replay once PostgreSQL persistence is enabled. |
| **`400 Bad Request`** | **Active HTTP Boundary** | `VALIDATION_ERROR` | Missing `Idempotency-Key`, missing required field, invalid quantity (`reportedQuantity < 0` or `receivedQuantity <= 0`), invalid timestamp, or unknown property. |
| **`415 Unsupported Media Type`** | **Active HTTP Boundary** | `UNSUPPORTED_MEDIA_TYPE` | Missing or non-JSON `Content-Type` (`text/plain`, `application/xml`) -> `"Unsupported Media Type: expected application/json"`. |
| **`404 Not Found`** | **Future Persisted Check** | `SNAPSHOT_NOT_FOUND` | Reserved for missing `supplierId`, `sku`, or `snapshotId` in storage sprint. |
| **`409 Conflict`** | **Future Persisted Check** | `DUPLICATE_EXTERNAL_RECEIPT_CONFLICT` | Reserved for conflicting duplicate `Idempotency-Key` or `(supplierId, externalReceiptRef)` in storage sprint. |
| **`422 Unprocessable Entity`** | **Future Persisted Check** | `UNLINKED_SUPPLIER_PRODUCT` | Reserved for unlinked `(supplierId, sku)` membership or snapshot mismatch in storage sprint. |

## Snapshot identity validation and idempotency (`POST /api/v1/stock-snapshots`)

Requests are validated at the HTTP boundary before the service or persistence layer runs. A rejected request writes nothing.

| Field | Rule |
|---|---|
| `sourceMessageId`, `supplierId`, `warehouseId`, `sku` | 1 to 128 / 64 non-blank characters (preserves existing `/api/v1` identifiers containing internal, leading, or trailing spaces, slashes, or dashes while rejecting blank/whitespace-only strings; narrower character rules are reserved for `/api/v2`) |
| `sourceVersion`, `unit` | non-blank text within the length limit |
| `reportedQuantity` | integer >= 0 (no upper bound in `/api/v1` per backward-compatibility policy; narrowing bounds is reserved for `/api/v2`) |
| `submittedAt` | RFC 3339 date-time |
| `Idempotency-Key` header | required, 1 to 128 non-blank characters (preserves existing `/api/v1` client key formats across snapshots and warehouse receipts) |

Outcomes:
- First use of a key: `201 Created`. The accepted snapshot carries its `sourceMessageId`, so diagnostics can trace the original submission.
- Same key and same payload (property order ignored): `200 OK` with the original snapshot; nothing is written again.
- Same key and a different payload: `409` with error code `IDEMPOTENCY_KEY_REUSED`; nothing is written, and the key is never echoed in the response.
- Any validation failure: `400` with error code `VALIDATION_ERROR`.

Current limitation: key tracking is process-local (`src/services/idempotency.ts`) and the persistence adapter is still the contract placeholder (`persisted: false`). The durable counterpart is the `idempotency_records` table (`request_fingerprint`), which the PostgreSQL write adapter will use.
### 3.3 `GET /api/v1/stock-snapshots/:snapshotId` (Subsequent Read & Diagnostics Lookup)
- **Response (`200 OK`, `persisted: true`):** Returns the stored snapshot record from `stock_snapshots`, including the persisted `sourceMessageId`, `sourceVersion`, `supplierId`, `warehouseId`, `sku`, `unit`, `reportedQuantity`, `submittedAt`, `status`, and `createdAt`.
- **Missing Snapshot (`404 Not Found`):** Returns `{ "error": { "code": "SNAPSHOT_NOT_FOUND", "message": "Stock snapshot '...' was not found" } }`.
- **Unconfigured Storage (`503 Service Unavailable`):** Returns `{ "error": { "code": "DEPENDENCY_UNAVAILABLE", "message": "Service dependency unavailable" } }`.
### 3.4 Duplicate Identity Defense: `Idempotency-Key` vs. Supplier-Scoped `sourceMessageId`
- **Transport Retry (`Idempotency-Key` + identical payload):** Resolved from `idempotency_records` (`idempotency_key` PK + `request_fingerprint` SHA-256) and returns `200 OK` with the original snapshot without inserting a second row.
- **Conflicting Reuse (`Idempotency-Key` + modified payload):** Rejected with `409 Conflict` (`IDEMPOTENCY_KEY_REUSED`); transaction rolls back and zero rows are written.
- **Same Supplier Re-Sending `sourceMessageId` Under a New `Idempotency-Key`:** Enforced by `uq_snapshots_source_msg UNIQUE (supplier_id, source_message_id)` and rejected with `409 Conflict` (`CONFLICT`).
- **Distinct Suppliers Reporting the Same `sourceMessageId`:** Permitted (`201 Created`) because `sourceMessageId` uniqueness is scoped per supplier (`(supplier_id, source_message_id)`), preventing cross-supplier identifier collisions.### 3.3 `GET /api/v1/stock-snapshots/:snapshotId` (Subsequent Read & Diagnostics Lookup)
- **Response (`200 OK`, `persisted: true`):** Returns the stored snapshot record from `stock_snapshots`, including the persisted `sourceMessageId`, `sourceVersion`, `supplierId`, `warehouseId`, `sku`, `unit`, `reportedQuantity`, `submittedAt`, `status`, and `createdAt`.
- **Missing Snapshot (`404 Not Found`):** Returns `{ "error": { "code": "SNAPSHOT_NOT_FOUND", "message": "Stock snapshot '...' was not found" } }`.
- **Unconfigured Storage (`503 Service Unavailable`):** Returns `{ "error": { "code": "DEPENDENCY_UNAVAILABLE", "message": "Service dependency unavailable" } }`.
### 3.4 Duplicate Identity Defense: `Idempotency-Key` vs. Supplier-Scoped `sourceMessageId`
- **Transport Retry (`Idempotency-Key` + identical payload):** Resolved from `idempotency_records` (`idempotency_key` PK + `request_fingerprint` SHA-256) and returns `200 OK` with the original snapshot without inserting a second row.
- **Conflicting Reuse (`Idempotency-Key` + modified payload):** Rejected with `409 Conflict` (`IDEMPOTENCY_KEY_REUSED`); transaction rolls back and zero rows are written.
- **Same Supplier Re-Sending `sourceMessageId` Under a New `Idempotency-Key`:** Enforced by `uq_snapshots_source_msg UNIQUE (supplier_id, source_message_id)` and rejected with `409 Conflict` (`CONFLICT`).
- **Distinct Suppliers Reporting the Same `sourceMessageId`:** Permitted (`201 Created`) because `sourceMessageId` uniqueness is scoped per supplier (`(supplier_id, source_message_id)`), preventing cross-supplier identifier collisions.### 3.5 Duplicate Identity Alternative & Correction Trade-Off
- **Why Supplier-Scoped Message Identity (`(supplierId, sourceMessageId)` + `Idempotency-Key`) Was Chosen Over Business-Field Deduplication:**
  - *Alternative Considered:* Deduplicating submissions purely by snapshot business fields—such as `(supplierId, warehouseId, sku, submittedAt)` or `(supplierId, warehouseId, sku, reportedQuantity, submittedAt)`.
  - *Why Business-Field Deduplication Falls Short:* Two distinct legitimate readings with the same quantity in the same timestamp granularity cannot be distinguished from a network retry, and any correction reusing the same `(supplierId, warehouseId, sku, submittedAt)` either collides as a duplicate or silently overwrites audit history.
- **How Corrections Reusing Business Fields Are Handled (Trade-Off):**
  - Accepted snapshots are append-only audit records (`created_at`, `updated_at`) keyed by `(supplier_id, source_message_id)`.
  - If a supplier submits a corrected quantity for the same `(supplierId, warehouseId, sku, submittedAt)`:
    - Reusing the original `Idempotency-Key` with the changed payload is rejected with `409 IDEMPOTENCY_KEY_REUSED`.
    - Reusing the original `sourceMessageId` under a new `Idempotency-Key` is rejected with `409 CONFLICT` (`uq_snapshots_source_msg`).
    - Submitting the correction with a **new `sourceMessageId`** and a **new `Idempotency-Key`** succeeds (`201 Created`) and records a distinct traceable snapshot row.
  - *Trade-Off:* Suppliers must generate a new `sourceMessageId` and `Idempotency-Key` for each correction even when business fields match an earlier submission, trading client key generation per correction for unambiguous audit traceability and deterministic retry safety.### 3.6 Observable Ingestion State Table (`POST /api/v1/stock-snapshots`)
| Outcome State | Request Condition | HTTP Status | Error / Persistence Mode | Database & Diagnostic Behavior |
| :--- | :--- | :--- | :--- | :--- |
| **Accepted New Snapshot** | Valid payload + new `Idempotency-Key` + new `(supplierId, sourceMessageId)` + valid `(supplierId, sku)` & `warehouseId` | `201 Created` | `persisted: true`, `persistenceMode: "POSTGRES"`, `status: "PENDING_RECEIPT"` | Inserts `stock_snapshots` + `idempotency_records` atomically; returns stored `sourceMessageId`. |
| **Safe Repeat (Retry)** | Same `Idempotency-Key` + identical payload (key order ignored) | `200 OK` | `persisted: true`, `persistenceMode: "POSTGRES"` | Returns original stored snapshot from `idempotency_records`; inserts zero new rows. |
| **Duplicate / Conflicting Reuse** | Same `Idempotency-Key` with changed payload, OR same `(supplierId, sourceMessageId)` under a new `Idempotency-Key` | `409 Conflict` | `IDEMPOTENCY_KEY_REUSED` or `CONFLICT` | Transaction rolls back; zero rows added; `Idempotency-Key` is never echoed. |
| **Invalid Input** | Missing `Idempotency-Key`, missing/blank required field, negative/non-integer quantity, invalid timestamp, or non-JSON `Content-Type` | `400 Bad Request` / `415` | `VALIDATION_ERROR` / `UNSUPPORTED_MEDIA_TYPE` | Rejected at HTTP boundary before persistence runs; zero rows written. |
| **Unknown Reference / Unlinked Pair** | Unknown `supplierId`, unknown `sku`, unlinked `(supplierId, sku)` membership, or unknown `warehouseId` | `422 Unprocessable Entity` | `UNPROCESSABLE_ENTITY` | Foreign-key violation (`23503`) rolls back transaction; client receives safe domain error; zero rows written. |
| **Unexpected Persistence Failure** | Unhandled PostgreSQL driver/connection/server error during snapshot write | `500 Internal Server Error` | `INTERNAL_SERVER_ERROR` (`"Internal Server Error"`) | Transaction rolls back; response hides internal SQL/credentials; structured log captures `requestId`, `pgCode`, and non-sensitive operational metadata (`operation`, `pgCode`) without logging client-supplied body fields. |## 4. Timeout Fault Diagnosis, Correction Trade-Off & Reproducible Synthetic Example
### 4.1 Timeout-After-Commit Fault Diagnosis
- **Scenario:** A supplier integration sends `POST /api/v1/stock-snapshots` with `Idempotency-Key: idem_gvp_20261214_501` and `sourceMessageId: msg_gvp_20261214_501`. PostgreSQL commits the transaction (`stock_snapshots` + `idempotency_records`), but a network drop prevents the HTTP `201 Created` response from reaching the client before its timeout expires.
- **Outcome on Retry:** When the integration retries with the same `Idempotency-Key` and identical payload, `PostgresExchangePersistence` matches `idempotency_key` and `request_fingerprint` inside `idempotency_records` and returns `200 OK` with the original `snapshotId` and `sourceMessageId`, preventing a second accepted snapshot row.
### 4.2 Correction Limitation & Next-Version (`/api/v2`) Decision
- **Limitation of Immutable `/api/v1` Deduplication:** Because `/api/v1` treats accepted snapshots as immutable audit events keyed by `(supplier_id, source_message_id)` and rejects changed payloads on an existing `Idempotency-Key` (`409 IDEMPOTENCY_KEY_REUSED`) or duplicate `sourceMessageId` (`409 CONFLICT`), a supplier cannot mutate an already accepted snapshot in place.
- **Operational & Next-Version Decision:**
  1. **Within `/api/v1`:** Corrections are recorded as new append-only snapshot events with a distinct `sourceMessageId` (e.g., `msg_gvp_20261214_501_corr1`) and distinct `Idempotency-Key`, preserving full audit history of both the original report (`240` crates) and the corrected report (`225` crates).
  2. **Planned `/api/v2` Extension:** A future `/api/v2/stock-snapshots` contract will introduce an explicit `supersedesSnapshotId` / adjustment-reason field so downstream reconciliation can link a superseding correction directly to the prior snapshot without mutating historical rows.
### 4.3 Reproducible Synthetic API Example
```bash
# 1. Submit synthetic snapshot (Green Valley Produce -> Northside Distribution Centre)
curl -i -X POST http://localhost:3000/api/v1/stock-snapshots \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: idem_gvp_20261214_501" \
  -d '{
    "sourceMessageId": "msg_gvp_20261214_501",
    "sourceVersion": "v1",
    "supplierId": "sup_gvp_001",
    "warehouseId": "wh_ndc_014",
    "sku": "sku_tomato_roma_crate",
    "unit": "crates",
    "reportedQuantity": 240,
    "submittedAt": "2026-12-14T09:00:00Z"
  }'
# -> 201 Created (persisted: true, persistenceMode: "POSTGRES", status: "PENDING_RECEIPT")
# 2. Retry after client timeout with identical key & payload -> 200 OK (same snapshotId, 0 new rows)
# 3. Retry with changed reportedQuantity (225) & same key -> 409 Conflict (IDEMPOTENCY_KEY_REUSED)
# 4. Read back persisted snapshot -> GET /api/v1/stock-snapshots/<snapshotId> -> 200 OK
```
## 4. Timeout Fault Diagnosis, Correction Trade-Off & Reproducible Synthetic Example
### 4.1 Timeout-After-Commit Fault Diagnosis
- **Scenario:** A supplier integration sends `POST /api/v1/stock-snapshots` with `Idempotency-Key: idem_gvp_20261214_501` and `sourceMessageId: msg_gvp_20261214_501`. PostgreSQL commits the transaction (`stock_snapshots` + `idempotency_records`), but a network drop prevents the HTTP `201 Created` response from reaching the client before its timeout expires.
- **Outcome on Retry:** When the integration retries with the same `Idempotency-Key` and identical payload, `PostgresExchangePersistence` matches `idempotency_key` and `request_fingerprint` inside `idempotency_records` and returns `200 OK` with the original `snapshotId` and `sourceMessageId`, preventing a second accepted snapshot row.
### 4.2 Correction Limitation & Next-Version (`/api/v2`) Decision
- **Limitation of Immutable `/api/v1` Deduplication:** Because `/api/v1` treats accepted snapshots as immutable audit events keyed by `(supplier_id, source_message_id)` and rejects changed payloads on an existing `Idempotency-Key` (`409 IDEMPOTENCY_KEY_REUSED`) or duplicate `sourceMessageId` (`409 CONFLICT`), a supplier cannot mutate an already accepted snapshot in place.
- **Operational & Next-Version Decision:**
  1. **Within `/api/v1`:** Corrections are recorded as new append-only snapshot events with a distinct `sourceMessageId` (e.g., `msg_gvp_20261214_501_corr1`) and distinct `Idempotency-Key`, preserving full audit history of both the original report (`240` crates) and the corrected report (`225` crates).
  2. **Planned `/api/v2` Extension:** A future `/api/v2/stock-snapshots` contract will introduce an explicit `supersedesSnapshotId` / adjustment-reason field so downstream reconciliation can link a superseding correction directly to the prior snapshot without mutating historical rows.
### 4.3 Reproducible Synthetic API Example
```bash
# 1. Submit synthetic snapshot (Green Valley Produce -> Northside Distribution Centre)
curl -i -X POST http://localhost:3000/api/v1/stock-snapshots \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: idem_gvp_20261214_501" \
  -d '{
    "sourceMessageId": "msg_gvp_20261214_501",
    "sourceVersion": "v1",
    "supplierId": "sup_gvp_001",
    "warehouseId": "wh_ndc_014",
    "sku": "sku_tomato_roma_crate",
    "unit": "crates",
    "reportedQuantity": 240,
    "submittedAt": "2026-12-14T09:00:00Z"
  }'
# -> 201 Created (persisted: true, persistenceMode: "POSTGRES", status: "PENDING_RECEIPT")
# 2. Retry after client timeout with identical key & payload -> 200 OK (same snapshotId, 0 new rows)
# 3. Retry with changed reportedQuantity (225) & same key -> 409 Conflict (IDEMPOTENCY_KEY_REUSED)
# 4. Read back persisted snapshot -> GET /api/v1/stock-snapshots/<snapshotId> -> 200 OK
```
## 5. Snapshot Quality Assessment Outcomes & Field Provenance
Every incoming stock snapshot is evaluated by `ExchangeApplicationService.assessSnapshotQuality` against configurable temporal thresholds relative to the service assessment timestamp (`qualityAssessedAt`) and quantity rules before persistence.
### 5.1 Rule Precedence & Temporal Boundaries
When multiple quality conditions apply simultaneously, rules are evaluated in the following explicit precedence order:
1. **Future Snapshot Timestamp (`submittedAt - qualityAssessedAt > SNAPSHOT_FUTURE_SKEW_MINUTES`):** Assigned `ACCEPTED_REVIEW_REQUIRED` with `qualityReasonCode: "FUTURE_SNAPSHOT_TIMESTAMP"`. Snapshots within the clock-skew allowance (`0 <= submittedAt - qualityAssessedAt <= SNAPSHOT_FUTURE_SKEW_MINUTES`) proceed to the remaining checks with the actual `qualityAssessedAt` retained and `submittedAt` unmodified.
2. **Stale Snapshot Submission (`qualityAssessedAt - submittedAt > SNAPSHOT_MAX_AGE_MINUTES`):** Evaluated **before** zero-quantity checks so an old zero-stock submission is still flagged as stale (`ACCEPTED_REVIEW_REQUIRED` with `qualityReasonCode: "STALE_SNAPSHOT_SUBMISSION"`). A snapshot **exactly on the threshold** (`qualityAssessedAt - submittedAt === SNAPSHOT_MAX_AGE_MINUTES`) is **current**.
3. **Zero Reported Quantity (`reportedQuantity === 0`):** Assigned `ACCEPTED_REVIEW_REQUIRED` with `qualityReasonCode: "ZERO_REPORTED_QUANTITY"`.
4. **Current & Positive Quantity (`reportedQuantity >= 1` within thresholds):** Assigned `ACCEPTED_FOR_USE` with `qualityReasonCode: "WITHIN_STALE_THRESHOLD"`.
### 5.2 Configured Thresholds & Operational Trade-Offs (Synthetic Daily Feed)
| Setting | Default | Why It Fits the Synthetic Daily Feed | Stricter Setting Trade-Off | More Tolerant Setting Trade-Off |
| :--- | :--- | :--- | :--- | :--- |
| **`SNAPSHOT_MAX_AGE_MINUTES`** | `1440` (24 hours) | Suppliers in the synthetic daily feed publish once per 24-hour cycle; a 1,440-minute window keeps an entire daily batch usable until the next scheduled report arrives. | Detects delayed feeds sooner, but increases false-positive operator review volume whenever a daily batch is delayed by routine transit or ERP scheduling jitter. | Reduces operator follow-up queue noise, but risks downstream allocation and planning decisions relying on yesterday's outdated inventory counts. |
| **`SNAPSHOT_FUTURE_SKEW_MINUTES`** | `5` (5 minutes) | Absorbs minor NTP drift and serialization delays across distributed supplier ERPs without flagging normal traffic, while catching misconfigured timezones or clock jumps. | Catches clock drift earlier, but routes healthy submissions from slightly fast supplier clocks into manual review unnecessarily. | Avoids review noise from larger clock offsets, but allows badly skewed or erroneous future timestamps to enter immediate operational use unreviewed. |
### 5.3 Usable vs. Follow-Up Statuses (`status`)
| Status | Category | Operational Meaning | When Assigned |
| :--- | :--- | :--- | :--- |
| **`ACCEPTED_FOR_USE`** | **Usable** | Snapshot passed intake validation and quality checks; downstream planning, allocation, and reconciliation workflows may consume it immediately. | `reportedQuantity > 0`, within `SNAPSHOT_MAX_AGE_MINUTES`, and not beyond `SNAPSHOT_FUTURE_SKEW_MINUTES`. |
| **`ACCEPTED_REVIEW_REQUIRED`** | **Follow-Up Required** | Snapshot is durably accepted for traceability and auditability, but flagged for operator follow-up before operational use. | Future timestamp beyond `SNAPSHOT_FUTURE_SKEW_MINUTES`, stale timestamp beyond `SNAPSHOT_MAX_AGE_MINUTES`, or `reportedQuantity === 0`. |
| **`PENDING_RECEIPT`** | **Lifecycle (In-Flight)** | Snapshot is awaiting physical warehouse receipt matching. | Assigned when transitioning into receipt matching workflows or for unassessed legacy records. |
| **`RECONCILED`** | **Lifecycle (Closed)** | Snapshot has been matched and reconciled against a recorded warehouse receipt. | Assigned once reconciliation completes. |
### 5.4 Quality Reason Codes (`qualityReasonCode`) & Assessment Timestamp (`qualityAssessedAt`)
| `qualityReasonCode` | Paired `status` | Meaning & Assignment Rule |
| :--- | :--- | :--- |
| **`WITHIN_STALE_THRESHOLD`** | `ACCEPTED_FOR_USE` | Reported quantity is positive (`>= 1`), submission age is `<= SNAPSHOT_MAX_AGE_MINUTES`, and future skew is `<= SNAPSHOT_FUTURE_SKEW_MINUTES`. |
| **`FUTURE_SNAPSHOT_TIMESTAMP`** | `ACCEPTED_REVIEW_REQUIRED` | `submittedAt` exceeds `qualityAssessedAt` by more than `SNAPSHOT_FUTURE_SKEW_MINUTES`. |
| **`STALE_SNAPSHOT_SUBMISSION`** | `ACCEPTED_REVIEW_REQUIRED` | Submission age (`qualityAssessedAt - submittedAt`) exceeds `SNAPSHOT_MAX_AGE_MINUTES` (takes precedence over `ZERO_REPORTED_QUANTITY`). |
| **`ZERO_REPORTED_QUANTITY`** | `ACCEPTED_REVIEW_REQUIRED` | Supplier reported `reportedQuantity = 0` on a non-future, non-stale submission. |
| **`NOT_ASSESSED`** | `PENDING_RECEIPT` / `RECONCILED` (legacy rows) | Assigned during migration `0009` backfill to pre-existing historical rows ingested before quality assessment existed (`qualityAssessedAt` remains `null`). |
- **How `qualityAssessedAt` is generated:** Generated directly from the application service clock in UTC (`new Date().toISOString()`) at intake quality assessment time. Both `qualityAssessedAt` and the supplier's unmodified `submittedAt` are stored as separate audit facts. Pre-migration historical rows backfilled with `NOT_ASSESSED` keep `quality_assessed_at = NULL`.
### 5.5 Supplier-Reported Source Evidence vs. Service-Generated Audit Fields
| Provenance | Fields (`API` / `stock_snapshots` column) | Mutability & Ownership |
| :--- | :--- | :--- |
| **Supplier-Reported Evidence** | `sourceMessageId` (`source_message_id`), `sourceVersion` (`source_version`), `supplierId` (`supplier_id`), `warehouseId` (`warehouse_id`), `sku`, `unit`, `reportedQuantity` (`reported_quantity`), `submittedAt` (`submitted_at`) | Supplied by the producer ERP/integration; stored unmodified as immutable source evidence. |
| **Service-Generated Audit Fields** | `snapshotId` (`snapshot_id`), `status`, `qualityReasonCode` (`quality_reason_code`), `qualityAssessedAt` (`quality_assessed_at`), `createdAt` (`created_at`), `updatedAt` (`updated_at`) | Generated exclusively by the backend service and database to record intake decisions and timestamps. |
