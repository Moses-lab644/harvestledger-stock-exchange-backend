# API v1 Integration Contract: Supplier Snapshots & Warehouse Receipts
## 1. Overview & Versioning
- **Base Path:** `/api/v1`
- **Content Type:** `application/json` (UTF-8)
- **Timestamps:** ISO-8601 UTC strings (e.g., `2026-12-09T06:30:00Z`)
- **Scope:** Defines the external write and read contracts for submitting **Supplier Stock Snapshots** and **Warehouse Receipts**, enforcing deterministic deduplication and idempotent retry behavior from v1 launch.
- **Versioning & Compatibility Policy (`/api/v1` vs. `/api/v2`):**
  - **Allowed within `/api/v1` (Non-Breaking):** Adding optional request fields, adding new response fields (e.g., extra metadata on reconciliation results), or adding new endpoints without altering existing routes.
  - **Requires a New Version (`/api/v2` Breaking Changes):** Removing or renaming existing endpoints or JSON fields (`sourceMessageId`, `reportedQuantity`, `receivedQuantity`), adding new **required** request fields or headers, narrowing validation rules (e.g., rejecting previously valid units or identifiers), changing identifier deduplication semantics (`Idempotency-Key` or `(supplierId/warehouseId, sourceMessageId)` behavior), or changing existing success/error status codes.
---
## 2. Required Correlation & Idempotency Rules
Both write endpoints (`POST /api/v1/supplier-snapshots` and `POST /api/v1/warehouse-receipts`) enforce two distinct identifiers on every request:
| Identifier | Location | Required | Purpose & Lifecycle |
| :--- | :--- | :--- | :--- |
| **`Idempotency-Key`** | HTTP Header (`Idempotency-Key`) | **Yes** | Identifies a single **HTTP transport attempt / logical operation**. Remains identical across network retries of the *exact same* request payload; changes when a client sends a *new* delivery. |
| **`sourceMessageId`** | JSON Request Body (`sourceMessageId`) | **Yes** | Identifies the **upstream business message** emitted by the supplier or warehouse system (e.g., an ERP export or WMS dock event ID). |
### Distinguishing Transport Retries vs. Repeated Delivery of the Same Supplier Message
| Scenario | `Idempotency-Key` Header | Body `sourceMessageId` | Payload Content | API Behavior & HTTP Status |
| :--- | :--- | :--- | :--- | :--- |
| **1. Initial Delivery** | New key (`idem_gvp_req_01`) | New ID (`msg_gvp_20261209_001`) | `240` crates tomatoes | Creates new record; returns **`201 Created`**. |
| **2. Transport Retry** (network timeout before reading `201`) | **Same** key (`idem_gvp_req_01`) | **Same** ID (`msg_gvp_20261209_001`) | **Identical** (`240` crates) | Replays original stored response (`200 OK`) without creating a duplicate row. |
| **3. Idempotency-Key Collision** (key reused with altered body) | **Same** key (`idem_gvp_req_01`) | Different or altered fields | Altered (`260` crates) | Rejected with **`409 Conflict`** (`IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`). |
| **4. Repeated Delivery of Same Upstream Message** (scheduler re-queues same message under new HTTP request) | **New** key (`idem_gvp_req_02`) | **Same** ID (`msg_gvp_20261209_001`) | Identical (`240` crates) | Deduplicated via unique `(supplierId, sourceMessageId)` constraint; returns **`200 OK`** with existing canonical snapshot (or **`409 Conflict`** if payload differs). |
| **5. Distinct New Stock Snapshot** (later harvest batch) | **New** key (`idem_gvp_req_03`) | **New** ID (`msg_gvp_20261209_002`) | `180` crates tomatoes | Processed as a new stock declaration; returns **`201 Created`**. |
---
## 3. Concrete Walkthrough: Synthetic Supplier Repeated Deliveries
Consider **Green Valley Produce** (`sup_gvp_001`) submitting a Roma tomato stock snapshot (`sku_tomato_roma_crate`) followed by two repeated delivery events:
1. **Attempt A — Initial Submission (`201 Created`)**
   - **Stable:** `supplierId = "sup_gvp_001"`, `sourceMessageId = "msg_gvp_20261209_001"`, `reportedQuantity = 240`
   - **Request Header:** `Idempotency-Key: idem_gvp_attempt_a`
   - **Result:** Persisted as `snapshotId = "snap_20261209_0042"` (`201 Created`).
2. **Attempt B — Transport Retry After Socket Timeout (`200 OK`)**
   - **What Remains Stable:** `Idempotency-Key` (`idem_gvp_attempt_a`), `sourceMessageId` (`msg_gvp_20261209_001`), and the full JSON body (`240` crates).
   - **What Changes:** Only the HTTP transport connection and replay metadata.
   - **Result:** HarvestLedger replays `snap_20261209_0042` (`200 OK`) without re-executing business logic.
3. **Attempt C — Repeated Delivery of the Same Supplier Message (`200 OK`)**
   - **What Remains Stable:** `supplierId` (`sup_gvp_001`), `sourceMessageId` (`msg_gvp_20261209_001`), and the business payload (`240` crates).
   - **What Changes:** The client sends a **new `Idempotency-Key`** (`idem_gvp_attempt_c`) because a scheduled job re-exported the same message.
   - **Result:** HarvestLedger finds `(sup_gvp_001, msg_gvp_20261209_001)` already stored under `snap_20261209_0042` and returns the existing record without double-counting stock.
---
## 4. Endpoint Specifications
### 4.1 Create Supplier Stock Snapshot (`POST /api/v1/supplier-snapshots`)
- **Required Headers:** `Content-Type: application/json`, `Idempotency-Key: <non-empty string, max 128 chars>`
- **Required Body Fields:**
  - `sourceMessageId` (`string`, non-empty): Upstream supplier message ID.
  - `supplierId` (`string`, non-empty): Canonical supplier identifier.
  - `warehouseId` (`string`, non-empty): Destination warehouse identifier.
  - `sku` (`string`, non-empty): Canonical product code.
  - `unit` (`string`, non-empty): Unit of measure (e.g., `crates`).
  - `reportedQuantity` (`integer`, `>= 0`): Declared physical unit count.
  - `submittedAt` (`string`, ISO-8601 UTC timestamp): Time supplier recorded the snapshot.
#### Example Request & Response (`201 Created` / `200 OK` on replay)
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
    // Response
    {
      "snapshotId": "snap_20261209_0042",
      "sourceMessageId": "msg_gvp_20261209_001",
      "supplierId": "sup_gvp_001",
      "warehouseId": "wh_ndc_014",
      "sku": "sku_tomato_roma_crate",
      "unit": "crates",
      "reportedQuantity": 240,
      "submittedAt": "2026-12-09T06:30:00Z",
      "status": "PENDING_RECEIPT",
      "createdAt": "2026-12-09T06:30:02Z"
    }
### 4.2 Create Warehouse Receipt (`POST /api/v1/warehouse-receipts`)
- **Required Headers:** `Content-Type: application/json`, `Idempotency-Key: <non-empty string, max 128 chars>`
- **Required Body Fields:**
  - `sourceMessageId` (`string`, non-empty): Upstream warehouse message ID.
  - `warehouseId` (`string`, non-empty): Receiving warehouse ID (must match linked snapshot).
  - `snapshotId` (`string`, non-empty): Existing `snapshotId` being received.
  - `sku` (`string`, non-empty): Canonical product code (must match linked snapshot).
  - `unit` (`string`, non-empty): Unit of measure (must match linked snapshot).
  - `receivedQuantity` (`integer`, `>= 0`): Verified physical count at the dock.
  - `receivedAt` (`string`, ISO-8601 UTC timestamp): Time dock count completed.
#### Example Request & Response (`201 Created` / `200 OK` on replay)
    POST /api/v1/warehouse-receipts HTTP/1.1
    Content-Type: application/json
    Idempotency-Key: idem_ndc_20261209_088
    {
      "sourceMessageId": "msg_ndc_20261209_088",
      "warehouseId": "wh_ndc_014",
      "snapshotId": "snap_20261209_0042",
      "sku": "sku_tomato_roma_crate",
      "unit": "crates",
      "receivedQuantity": 210,
      "receivedAt": "2026-12-09T11:15:00Z"
    }
    // Response
    {
      "receiptId": "rcpt_20261209_0118",
      "sourceMessageId": "msg_ndc_20261209_088",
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
      "createdAt": "2026-12-09T11:15:01Z"
    }
### 4.3 Read Endpoints
- `GET /api/v1/supplier-snapshots/:snapshotId` (`200 OK` or `404 Not Found`)
- `GET /api/v1/warehouse-receipts/:receiptId` (`200 OK` or `404 Not Found`)
---
## 5. Standard Error Responses
| HTTP Status | Error Code | Condition |
| :--- | :--- | :--- |
| **`400 Bad Request`** | `MISSING_IDEMPOTENCY_KEY` | `Idempotency-Key` header is absent or blank. |
| **`400 Bad Request`** | `VALIDATION_ERROR` | Missing `sourceMessageId`, negative quantity, invalid ISO-8601 timestamp, or malformed JSON. |
| **`404 Not Found`** | `SNAPSHOT_NOT_FOUND` | `snapshotId` referenced in `POST /api/v1/warehouse-receipts` (or `GET`) does not exist. |
| **`409 Conflict`** | `IDEMPOTENCY_KEY_PAYLOAD_MISMATCH` | `Idempotency-Key` was previously used with a different request payload. |
| **`409 Conflict`** | `DUPLICATE_SOURCE_MESSAGE_CONFLICT` | `(supplierId/warehouseId, sourceMessageId)` was already ingested with conflicting fields under a new `Idempotency-Key`. |
| **`422 Unprocessable Entity`** | `SNAPSHOT_ATTRIBUTE_MISMATCH` | Receipt `sku`, `unit`, or `warehouseId` does not match the referenced supplier snapshot. |

