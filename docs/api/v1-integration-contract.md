# API v1 Integration Contract: Stock Snapshots & Warehouse Receipts
## 1. Versioning & Compatibility Decision (`/api/v1`)
- **URL Prefix:** All v1 integration endpoints live under **`/api/v1`**:
  - `POST /api/v1/stock-snapshots`
  - `POST /api/v1/warehouse-receipts`
- **Canonical Schema Source:** Fastify-compatible JSON Schemas are defined in `src/contracts/v1/schemas.ts` ahead of route implementation so HTTP validation rules, status codes, and consumer obligations are fixed explicitly.
- **Compatibility Decision:**
  - **Immutable Meaning of `/api/v1` Fields:** Once published under `/api/v1`, existing field names, data types, units, and business semantics (`sourceMessageId`, `sourceVersion`, `supplierId`, `externalReceiptRef`, `reportedQuantity`, `receivedQuantity`, `submittedAt`, `receivedAt`) will **never** change meaning in place.
  - **Non-Breaking Evolutions Permitted in `/api/v1`:** Adding optional request properties, adding new response properties, or adding new endpoints under `/api/v1/...` without altering existing required fields or status code behavior.
  - **Introducing `/api/v2` for Breaking Changes:** Any breaking contract change—removing or renaming fields, adding new **required** fields or headers, tightening quantity bounds, altering deduplication rules, or changing field meanings—will be introduced under a new `/api/v2` URL prefix while `/api/v1` continues serving existing integrations unchanged.
---
## 2. Syntactic HTTP-Boundary Validation vs. Persisted-Data Business Checks
| Validation Stage | Where Enforced | What Is Checked | Example Failures & HTTP Status |
| :--- | :--- | :--- | :--- |
| **Stage 1: Media-Type & Syntactic Validation (HTTP Boundary)** | Fastify content-type parser & JSON Schema (`src/contracts/v1/schemas.ts`) before handler execution | Media type (`Content-Type: application/json`), required `Idempotency-Key` header, required JSON fields (`sourceMessageId`, `sourceVersion`, `supplierId`, `sku`, timestamps, quantities), types (`integer`), quantity bounds (`reportedQuantity >= 0`, `receivedQuantity >= 1`), ISO-8601 `date-time` format, and `additionalProperties: false`. | Non-JSON `Content-Type` -> **`415 Unsupported Media Type`**; missing `Idempotency-Key`, missing `sourceVersion`, `receivedQuantity: 0` or `-1` or `1.5`, invalid timestamp, or unknown property -> **`400 Bad Request`**. |
| **Stage 2: Business & State Checks (Persisted Data)** | Application domain & PostgreSQL transaction layer after schema parsing | Checks requiring persisted state: duplicate `Idempotency-Key` replay (`200 OK`) vs. payload conflict (`409 Conflict`), duplicate `(supplier_id, source_message_id)` or `(supplier_id, external_receipt_ref)` detection (`200 OK` / `409 Conflict`), supplier/product existence (`404 Not Found`), active supplier-product membership (`422 Unprocessable Entity`), and receipt-to-snapshot attribute agreement (`422 Unprocessable Entity`). | Unknown `supplierId` or `snapshotId` -> **`404 Not Found`**; reused `Idempotency-Key` with altered payload -> **`409 Conflict`**; unlinked `(supplierId, sku)` -> **`422 Unprocessable Entity`**. |
---
## 3. Endpoint Contracts & Traceability Fields
### 3.1 Submit Stock Snapshot (`POST /api/v1/stock-snapshots`)
- **Intended Audience / Producers:** **Supplier Integrations & Producer ERP Systems** (e.g., Green Valley Produce) reporting harvested produce prepared for distribution intake.
- **Required Headers:** `Content-Type: application/json`, `Idempotency-Key: <non-empty string, max 128 chars>`
- **Traceability & Schema Rules (`createStockSnapshotBodySchema`):**
  - `sourceMessageId` (`string`, 1..128 chars, required): Upstream supplier message identifier.
  - `sourceVersion` (`string`, 1..64 chars, required): Upstream payload/message schema version (e.g., `"1.0"`).
  - `supplierId` (`string`, 1..64 chars, required): Canonical supplier identifier.
  - `warehouseId` (`string`, 1..64 chars, required): Target distribution centre identifier.
  - `sku` (`string`, 1..64 chars, required): Canonical product SKU.
  - `unit` (`string`, 1..32 chars, required): Counting unit (`crates`).
  - `reportedQuantity` (`integer`, `>= 0`, required): Non-negative integer quantity declared by the supplier.
  - `submittedAt` (`string`, ISO-8601 `date-time`, required): Source event timestamp in UTC.
#### Complete Request Example
    POST /api/v1/stock-snapshots HTTP/1.1
    Content-Type: application/json
    Idempotency-Key: idem_gvp_20261209_001
    {
      "sourceMessageId": "msg_gvp_20261209_001",
      "sourceVersion": "1.0",
      "supplierId": "sup_gvp_001",
      "warehouseId": "wh_ndc_014",
      "sku": "sku_tomato_roma_crate",
      "unit": "crates",
      "reportedQuantity": 240,
      "submittedAt": "2026-12-09T06:30:00Z"
    }
#### Success Response (`201 Created` on initial submission, `200 OK` on identical retry)
    {
      "snapshotId": "snap_20261209_0042",
      "sourceMessageId": "msg_gvp_20261209_001",
      "sourceVersion": "1.0",
      "supplierId": "sup_gvp_001",
      "warehouseId": "wh_ndc_014",
      "sku": "sku_tomato_roma_crate",
      "unit": "crates",
      "reportedQuantity": 240,
      "submittedAt": "2026-12-09T06:30:00Z",
      "status": "PENDING_RECEIPT",
      "persisted": false,
      "persistenceMode": "CONTRACT_PLACEHOLDER",
      "createdAt": "2026-12-09T06:30:02Z"
    }
---
### 3.2 Submit Warehouse Receipt (`POST /api/v1/warehouse-receipts`)
- **Intended Audience / Producers:** **Warehouse Management Systems (WMS) & Distribution Centre Dock Operators** (e.g., Northside Distribution Centre) recording verified physical intake counts upon arrival.
- **Required Headers:** `Content-Type: application/json`, `Idempotency-Key: <non-empty string, max 128 chars>`
- **Traceability & Schema Rules (`createWarehouseReceiptBodySchema`):**
  - `sourceMessageId` (`string`, 1..128 chars, required): Upstream warehouse message identifier.
  - `supplierId` (`string`, 1..64 chars, required): Supplier identifier paired with `externalReceiptRef` for supplier-scoped deduplication and membership checks.
  - `externalReceiptRef` (`string`, 1..128 chars, required): Stable external dock-receipt reference.
  - `warehouseId` (`string`, 1..64 chars, required): Receiving distribution centre identifier.
  - `snapshotId` (`string`, 1..64 chars, required): Linked supplier stock snapshot identifier.
  - `sku` (`string`, 1..64 chars, required): Canonical product SKU.
  - `unit` (`string`, 1..32 chars, required): Counting unit (`crates`).
  - `receivedQuantity` (`integer`, `>= 1`, required): **Positive integer** (`> 0`) verified physical quantity received at the dock; `0`, negative, and fractional values are rejected.
  - `receivedAt` (`string`, ISO-8601 `date-time`, required): Source event timestamp when the dock count occurred in UTC.
#### Complete Request Example
    POST /api/v1/warehouse-receipts HTTP/1.1
    Content-Type: application/json
    Idempotency-Key: idem_ndc_20261209_088
    {
      "sourceMessageId": "msg_ndc_20261209_088",
      "supplierId": "sup_gvp_001",
      "externalReceiptRef": "ext_rcpt_20261209_088",
      "warehouseId": "wh_ndc_014",
      "snapshotId": "snap_20261209_0042",
      "sku": "sku_tomato_roma_crate",
      "unit": "crates",
      "receivedQuantity": 210,
      "receivedAt": "2026-12-09T11:15:00Z"
    }
#### Success Response (`201 Created` on initial submission, `200 OK` on identical retry)
    {
      "receiptId": "rcpt_20261209_0118",
      "sourceMessageId": "msg_ndc_20261209_088",
      "supplierId": "sup_gvp_001",
      "externalReceiptRef": "ext_rcpt_20261209_088",
      "warehouseId": "wh_ndc_014",
      "snapshotId": "snap_20261209_0042",
      "sku": "sku_tomato_roma_crate",
      "unit": "crates",
      "receivedQuantity": 210,
      "receivedAt": "2026-12-09T11:15:00Z",
      "reconciliation": {
        "reconciliationId": "rec_20261209_0089",
        "reportedQuantity": 240,
        "receivedQuantity": 210,
        "varianceQuantity": -30,
        "status": "DISCREPANCY_SHORTAGE"
      },
      "persisted": false,
      "persistenceMode": "CONTRACT_PLACEHOLDER",
      "createdAt": "2026-12-09T11:15:01Z"
    }
---
## 4. Standard Error Envelope & HTTP Status Codes
All `4xx` / `5xx` responses—including syntactic validation failures, unsupported media types, missing records, and conflicts—return the common JSON error envelope:
    {
      "error": {
        "code": "UNSUPPORTED_MEDIA_TYPE",
        "message": "Unsupported Media Type"
      }
    }
| HTTP Status | Stage | Error Code Example | Meaning |
| :--- | :--- | :--- | :--- |
| **`201 Created`** | Persisted | — | New stock snapshot or warehouse receipt accepted and persisted. |
| **`200 OK`** | Persisted | — | Identical retry replayed without creating a duplicate record. |
| **`400 Bad Request`** | Syntactic | `VALIDATION_ERROR` | Missing `Idempotency-Key`, missing required field (such as `sourceVersion`), invalid quantity (`receivedQuantity <= 0` or fractional), invalid timestamp, or unknown property. |
| **`404 Not Found`** | Persisted | `SNAPSHOT_NOT_FOUND` | Referenced `supplierId`, `sku`, or `snapshotId` does not exist. |
| **`409 Conflict`** | Persisted | `DUPLICATE_EXTERNAL_RECEIPT_CONFLICT` | Duplicate `Idempotency-Key` or `(supplierId, externalReceiptRef)` submitted with conflicting payload fields. |
| **`415 Unsupported Media Type`** | Syntactic | `UNSUPPORTED_MEDIA_TYPE` | Request `Content-Type` header is missing or is not `application/json` (e.g., `text/plain` or `application/xml`). |
| **`422 Unprocessable Entity`** | Persisted | `UNLINKED_SUPPLIER_PRODUCT` | Unlinked `(supplierId, sku)` membership or receipt attribute mismatch against linked snapshot. |


