# API v1 Integration Contract: Supplier Stock Snapshots & Warehouse Receipts
## 1. Versioning & Compatibility Decision (`/api/v1`)
- **URL Prefix:** All v1 integration endpoints live under **`/api/v1`** (`POST /api/v1/supplier-snapshots`, `POST /api/v1/warehouse-receipts`).
- **Canonical Schema Source:** Fastify-compatible JSON Schemas are defined in `src/contracts/v1/schemas.ts` ahead of route implementation so validation rules, status codes, and consumer responsibilities are deliberate rather than inferred.
- **Compatibility Decision:**
  - **Immutable Meaning of `/api/v1` Fields:** Once published under `/api/v1`, existing field names, data types, units, and business semantics (`sourceMessageId`, `supplierId`, `externalReceiptRef`, `reportedQuantity`, `receivedQuantity`, `submittedAt`, `receivedAt`) will **never** change meaning in place.
  - **Non-Breaking Evolutions Permitted in `/api/v1`:** Adding optional request properties, adding new response properties, or adding new endpoints under `/api/v1/...` without altering existing required fields or status codes.
  - **Introducing `/api/v2` for Breaking Changes:** Any breaking contract change—removing or renaming fields, adding new **required** fields or headers, tightening bounds, altering deduplication rules, or changing field meanings—will be introduced under a new `/api/v2` URL prefix while `/api/v1` continues serving existing integrations unchanged.
---
## 2. Syntactic HTTP-Boundary Validation vs. Persisted-Data Business Checks
| Validation Stage | Where Enforced | What Is Checked | Example Failures & HTTP Status |
| :--- | :--- | :--- | :--- |
| **Stage 1: Syntactic Validation (HTTP Boundary)** | Fastify JSON Schema (`src/contracts/v1/schemas.ts`) before handler execution | Request structure, required headers (`Idempotency-Key`), required JSON fields (`sourceMessageId`, `supplierId`, `sku`, timestamps, quantities), types (`integer`), non-negative bounds (`minimum: 0`), ISO-8601 `date-time` format, and `additionalProperties: false`. | Missing `Idempotency-Key`, missing `sourceMessageId`, negative quantity (`-1`), invalid ISO timestamp, or unknown property -> **`400 Bad Request`**. |
| **Stage 2: Business & State Checks (Persisted Data)** | Application domain & PostgreSQL transaction layer after schema parsing | Checks requiring persisted state: duplicate `Idempotency-Key` replay (`200 OK`) vs. payload conflict (`409 Conflict`), duplicate `(supplier_id, source_message_id)` or `(supplier_id, external_receipt_ref)` detection (`200 OK` / `409 Conflict`), supplier/product existence (`404 Not Found`), active supplier-product membership (`422 Unprocessable Entity`), and receipt-to-snapshot attribute agreement (`422 Unprocessable Entity`). | Unknown `supplierId` or `snapshotId` -> **`404 Not Found`**; reused `Idempotency-Key` with altered payload -> **`409 Conflict`**; unlinked `(supplierId, sku)` -> **`422 Unprocessable Entity`**. |
---
## 3. Endpoint Contracts & Traceability Fields
### 3.1 Create Supplier Stock Snapshot (`POST /api/v1/supplier-snapshots`)
    POST /api/v1/supplier-snapshots HTTP/1.1
    Content-Type: application/json
    Idempotency-Key: idem_gvp_20261209_001
    {
      "sourceMessageId": "msg_gvp_20261209_001",
      "supplierId": "sup_gvp_001",
      "warehouseId": "wh_ndc_014",
      "sku": "sku_tomato_roma_crate",
      "unit": "crates",
      "reportedQuantity": 240,
      "submittedAt": "2026-12-09T06:30:00Z"
    }
- **Response (`201 Created` / `200 OK` on retry):** Returns `snapshotId`, all echoed traceability fields (`sourceMessageId`, `supplierId`, `warehouseId`, `sku`, `unit`, `reportedQuantity`, `submittedAt`), `status` (`PENDING_RECEIPT` | `RECONCILED`), and `createdAt`.
### 3.2 Create Warehouse Receipt (`POST /api/v1/warehouse-receipts`)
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
- **Response (`201 Created` / `200 OK` on retry):** Returns `receiptId`, all echoed traceability fields, embedded `reconciliation` (`reconciliationId`, `reportedQuantity`, `receivedQuantity`, `varianceQuantity`, `status`), and `createdAt`.
---
## 4. Standard Error Envelope & HTTP Status Codes
    {
      "error": {
        "code": "VALIDATION_ERROR",
        "message": "body/reportedQuantity must be >= 0"
      }
    }
| HTTP Status | Stage | Meaning |
| :--- | :--- | :--- |
| **`201 Created`** | Persisted | New snapshot or receipt recorded for the first time. |
| **`200 OK`** | Persisted | Identical retry replayed without creating a duplicate record. |
| **`400 Bad Request`** | Syntactic | Missing `Idempotency-Key`, missing required field, negative quantity, invalid timestamp, or unknown property. |
| **`404 Not Found`** | Persisted | Referenced `supplierId`, `sku`, or `snapshotId` does not exist. |
| **`409 Conflict`** | Persisted | Duplicate `Idempotency-Key` or `(supplierId, externalReceiptRef)` submitted with conflicting payload fields. |
| **`422 Unprocessable Entity`** | Persisted | Unlinked `(supplierId, sku)` membership or receipt attribute mismatch against linked snapshot. |
