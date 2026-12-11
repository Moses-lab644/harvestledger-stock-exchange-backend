# Traceable Reconciliation Data Model
> **Scope Note:** This document specifies the logical and relational data model for the HarvestLedger Supplier Stock Exchange prior to generating database migration scripts. No SQL migration files are created in this task.
---
## 1. Traceability & Operational State Principles
Every record in HarvestLedger is modeled so operations and auditors can trace any outcome back to the exact supplier, product, upstream message, event timestamp, and workflow state:
1. **Complete Master-to-Outcome Lineage:** Every `reconciliation_results` record traces consistently through `warehouse_receipts` and `supplier_stock_snapshots` to defined `suppliers` and `products` master records.
2. **Sender & External Reference Lineage:** Inbound messages carry canonical actor IDs (`supplier_id`, `warehouse_id`), upstream external reference IDs (`source_message_id`), and transport `idempotency_key` headers.
3. **Dual Timestamps (Event Time vs. Ingestion Time):** Source event timestamps (`submitted_at`, `received_at`) are stored separately from server ingestion/computation timestamps (`created_at`, `reconciled_at`, `resolved_at`) in UTC (`TIMESTAMPTZ`).
4. **Explicit Submission & Follow-Up States:**
   - **Inbound Submissions (`ingestion_submissions`):** Explicitly distinguish `ACCEPTED` submissions from `REJECTED` submissions with structured `rejection_code` and `rejection_reason` diagnostics.
   - **Discrepancy Follow-Up (`reconciliation_results.follow_up_status`):** Tracks investigation progress (`NOT_REQUIRED` -> `OPEN` -> `IN_REVIEW` -> `RESOLVED`) alongside `resolved_by`, `resolution_notes`, and `resolved_at` **without altering or overwriting** the original `reported_quantity`, `received_quantity`, `variance_quantity`, or discrepancy `status`.
---
## 2. Entity-Relationship Overview
    suppliers (1) -------< (N) supplier_stock_snapshots (1) ----< (N) warehouse_receipts
                                      ^                                      |
    products (1) ---------------------+                                      | (1)
       |                                                                     v
       +-----------------> (N) warehouse_receipts (1) --------> (1) reconciliation_results
                                      ^                                      ^
                                      |                                      |
                                      +------- (composite FK: receipt_id + snapshot_id)
    ingestion_submissions  (audit log of all ACCEPTED and REJECTED inbound requests)
    idempotency_records    (HTTP transport deduplication store keyed by Idempotency-Key)
---
## 3. Entity Definitions & Field Specifications
### 3.1 `suppliers`
Master entity defining registered agricultural suppliers authorized to submit stock snapshots.
| Column | Type | Null | Constraint / Default | Traceability Role |
| :--- | :--- | :--- | :--- | :--- |
| `supplier_id` | `VARCHAR(64)` | NO | `PRIMARY KEY` | Canonical internal/external supplier identifier (e.g., `sup_gvp_001`). |
| `supplier_code` | `VARCHAR(64)` | NO | `UNIQUE` | Human-readable business registration code (e.g., `GVP-NORTH-01`). |
| `name` | `VARCHAR(160)` | NO | Not empty | Legal/trading name (e.g., `Green Valley Produce`). |
| `status` | `VARCHAR(32)` | NO | `CHECK (status IN ('ACTIVE', 'SUSPENDED'))` | Controls whether new snapshots from this supplier are accepted. |
| `created_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Timestamp when supplier onboarding was recorded in UTC. |
| `updated_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Timestamp of last supplier metadata update in UTC. |
### 3.2 `products`
Master entity defining canonical produce SKUs and their standard measurement units.
| Column | Type | Null | Constraint / Default | Traceability Role |
| :--- | :--- | :--- | :--- | :--- |
| `sku` | `VARCHAR(64)` | NO | `PRIMARY KEY` | Canonical product identifier (e.g., `sku_tomato_roma_crate`). |
| `name` | `VARCHAR(160)` | NO | Not empty | Standardized commodity description (e.g., `Roma Tomatoes - Standard Crate`). |
| `default_unit` | `VARCHAR(32)` | NO | Not empty | Canonical counting unit (`crates`) enforced across snapshots and receipts. |
| `status` | `VARCHAR(32)` | NO | `CHECK (status IN ('ACTIVE', 'DISCONTINUED'))` | Prevents submissions against retired product codes. |
| `created_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Timestamp when product SKU was registered in UTC. |
| `updated_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Timestamp of last product catalog update in UTC. |
### 3.3 `supplier_stock_snapshots`
Stores accepted, immutable stock declarations submitted by a registered supplier for a registered product.
| Column | Type | Null | Constraint / Default | Traceability Role |
| :--- | :--- | :--- | :--- | :--- |
| `snapshot_id` | `VARCHAR(64)` | NO | `PRIMARY KEY` | Canonical snapshot identifier (e.g., `snap_20261209_0042`). |
| `supplier_id` | `VARCHAR(64)` | NO | `FOREIGN KEY -> suppliers(supplier_id)` | Links snapshot to the defined `suppliers` master record. |
| `sku` | `VARCHAR(64)` | NO | `FOREIGN KEY -> products(sku)` | Links snapshot to the defined `products` master record. |
| `source_message_id` | `VARCHAR(128)` | NO | `UNIQUE (supplier_id, source_message_id)` | External supplier message reference for deduplication and audit trace. |
| `warehouse_id` | `VARCHAR(64)` | NO | Not empty | Target distribution centre identifier (e.g., `wh_ndc_014`). |
| `unit` | `VARCHAR(32)` | NO | Not empty | Unit of measure (`crates`); validated against `products.default_unit`. |
| `reported_quantity` | `INTEGER` | NO | `CHECK (reported_quantity >= 0)` | Declared physical quantity reported by the supplier. |
| `submitted_at` | `TIMESTAMPTZ` | NO | Source event timestamp | Tells operations **when the supplier recorded the stock** in UTC. |
| `status` | `VARCHAR(32)` | NO | `CHECK (status IN ('PENDING_RECEIPT', 'RECONCILED'))` | Lifecycle state showing whether physical receipt has occurred. |
| `created_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Tells auditors **when HarvestLedger ingested the snapshot** in UTC. |
### 3.4 `warehouse_receipts`
Stores accepted physical dock counts submitted by a warehouse system referencing an existing supplier snapshot.
| Column | Type | Null | Constraint / Default | Traceability Role |
| :--- | :--- | :--- | :--- | :--- |
| `receipt_id` | `VARCHAR(64)` | NO | `PRIMARY KEY` | Canonical receipt identifier (e.g., `rcpt_20261209_0118`). |
| `snapshot_id` | `VARCHAR(64)` | NO | `FOREIGN KEY -> supplier_stock_snapshots(snapshot_id)`, `UNIQUE (receipt_id, snapshot_id)` | Links receipt to its parent snapshot and supports composite FK integrity on results. |
| `sku` | `VARCHAR(64)` | NO | `FOREIGN KEY -> products(sku)` | Canonical product SKU; must match `supplier_stock_snapshots.sku`. |
| `source_message_id` | `VARCHAR(128)` | NO | `UNIQUE (warehouse_id, source_message_id)` | **External reference field** identifying the upstream warehouse intake message. |
| `warehouse_id` | `VARCHAR(64)` | NO | Not empty | Receiving warehouse identifier (`wh_ndc_014`); must match snapshot `warehouse_id`. |
| `unit` | `VARCHAR(32)` | NO | Not empty | Unit of measure (`crates`); must match snapshot `unit`. |
| `received_quantity` | `INTEGER` | NO | `CHECK (received_quantity >= 0)` | Verified physical quantity counted at the warehouse dock. |
| `received_at` | `TIMESTAMPTZ` | NO | Source event timestamp | Tells operations **when the dock count occurred** in UTC. |
| `created_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Tells auditors **when HarvestLedger ingested the receipt** in UTC. |
### 3.5 `reconciliation_results`
Stores the immutable reconciliation outcome and tracks discrepancy follow-up workflow from open investigation to completion.
| Column | Type | Null | Constraint / Default | Traceability Role |
| :--- | :--- | :--- | :--- | :--- |
| `reconciliation_id` | `VARCHAR(64)` | NO | `PRIMARY KEY` | Canonical reconciliation identifier (e.g., `rec_20261209_0089`). |
| `receipt_id` | `VARCHAR(64)` | NO | `UNIQUE, FOREIGN KEY -> warehouse_receipts(receipt_id)` | One-to-one link to the evaluated warehouse receipt. |
| `snapshot_id` | `VARCHAR(64)` | NO | `FOREIGN KEY (receipt_id, snapshot_id) -> warehouse_receipts(receipt_id, snapshot_id)` | Guarantees `snapshot_id` on the result is always identical to `warehouse_receipts.snapshot_id`. |
| `reported_quantity` | `INTEGER` | NO | `CHECK (reported_quantity >= 0)` | Immutable snapshot quantity at reconciliation time. |
| `received_quantity` | `INTEGER` | NO | `CHECK (received_quantity >= 0)` | Immutable receipt quantity at reconciliation time. |
| `variance_quantity` | `INTEGER` | NO | `received_quantity - reported_quantity` | Immutable signed discrepancy (`0` match, `< 0` shortage, `> 0` overage). |
| `status` | `VARCHAR(32)` | NO | `CHECK (status IN ('MATCHED', 'DISCREPANCY_SHORTAGE', 'DISCREPANCY_OVERAGE'))` | Immutable reconciliation classification. |
| `reconciled_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Timestamp when reconciliation was computed in UTC. |
| `follow_up_status` | `VARCHAR(32)` | NO | `CHECK (follow_up_status IN ('NOT_REQUIRED', 'OPEN', 'IN_REVIEW', 'RESOLVED'))` | Identifies unresolved follow-up (`OPEN`, `IN_REVIEW`) vs. completed (`RESOLVED`) or matched (`NOT_REQUIRED`). |
| `resolved_by` | `VARCHAR(64)` | YES | Null until resolved | Operator/reviewer ID who completed discrepancy investigation. |
| `resolution_notes` | `TEXT` | YES | Null until resolved | Audit explanation of root cause (e.g., transit spoilage or dock miscount) without altering original figures. |
| `resolved_at` | `TIMESTAMPTZ` | YES | Null until resolved | Timestamp when follow-up work finished in UTC. |
### 3.6 `ingestion_submissions`
Records every inbound write attempt (`ACCEPTED` or `REJECTED`) so rejected payloads remain visible and explainable to operators.
| Column | Type | Null | Constraint / Default | Traceability Role |
| :--- | :--- | :--- | :--- | :--- |
| `submission_id` | `VARCHAR(64)` | NO | `PRIMARY KEY` | Unique audit ID for every inbound API submission attempt. |
| `endpoint` | `VARCHAR(128)` | NO | Not empty | Target route (`POST /api/v1/supplier-snapshots` or `POST /api/v1/warehouse-receipts`). |
| `idempotency_key` | `VARCHAR(128)` | YES | Nullable if missing in bad request | Client-supplied `Idempotency-Key` header if present. |
| `actor_id` | `VARCHAR(64)` | YES | Nullable if malformed JSON | Extracted `supplierId` or `warehouseId` for operator filtering. |
| `source_message_id` | `VARCHAR(128)` | YES | Nullable if malformed JSON | Extracted upstream message reference for support lookup. |
| `processing_status` | `VARCHAR(16)` | NO | `CHECK (processing_status IN ('ACCEPTED', 'REJECTED'))` | Explicitly separates valid accepted inputs from rejected inputs. |
| `http_status` | `INTEGER` | NO | `201`, `200`, `400`, `404`, `409`, `422` | HTTP response code returned to the sender. |
| `rejection_code` | `VARCHAR(64)` | YES | Null when `ACCEPTED` | Structured error code (e.g., `UNKNOWN_SUPPLIER`, `SNAPSHOT_NOT_FOUND`, `VALIDATION_ERROR`). |
| `rejection_reason` | `TEXT` | YES | Null when `ACCEPTED` | Human-readable explanation of why the submission was rejected. |
| `linked_resource_id` | `VARCHAR(64)` | YES | Null when `REJECTED` | Points to `snapshot_id` or `receipt_id` when `ACCEPTED`. |
| `received_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Timestamp when HarvestLedger received the submission in UTC. |
### 3.7 `idempotency_records`
Stores HTTP `Idempotency-Key` outcomes for deterministic transport retry replay (`200 OK`) and payload-mismatch protection (`409 Conflict`).
| Column | Type | Null | Constraint / Default | Traceability Role |
| :--- | :--- | :--- | :--- | :--- |
| `idempotency_key` | `VARCHAR(128)` | NO | `PRIMARY KEY` | Client-supplied `Idempotency-Key` HTTP header. |
| `endpoint` | `VARCHAR(128)` | NO | Not empty | Target route for the idempotent operation. |
| `request_fingerprint` | `CHAR(64)` | NO | SHA-256 hex digest | Canonical payload hash to detect conflicting key reuse (`409 Conflict`). |
| `response_status` | `INTEGER` | NO | `201` | Original HTTP status replayed on retry. |
| `response_body` | `JSONB` | NO | Serialized JSON | Exact response JSON replayed on retry. |
| `resource_id` | `VARCHAR(64)` | NO | Not empty | Created `snapshot_id` or `receipt_id`. |
| `created_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Timestamp of initial successful processing. |
---
## 4. Relationship Integrity Controls (Database vs. Application Layer)
| Integrity Control | Enforcement Layer | Rule & Purpose |
| :--- | :--- | :--- |
| **Valid Supplier & Product References** | **Database (`FOREIGN KEY`)** + **Application** | `supplier_stock_snapshots.supplier_id -> suppliers(supplier_id)` and `sku -> products(sku)` ensure snapshots reference registered records; application layer verifies `status = 'ACTIVE'` before accepting. |
| **Valid Snapshot & Product on Receipts** | **Database (`FOREIGN KEY`)** | `warehouse_receipts.snapshot_id -> supplier_stock_snapshots(snapshot_id)` and `sku -> products(sku)` prevent orphaned receipts. |
| **Consistent Result-to-Receipt Snapshot Link** | **Database (Composite `FOREIGN KEY`)** + **Application** | `warehouse_receipts` defines `UNIQUE (receipt_id, snapshot_id)` and `reconciliation_results` enforces `FOREIGN KEY (receipt_id, snapshot_id) REFERENCES warehouse_receipts(receipt_id, snapshot_id)`. In addition, the application service computes `reconciliation_results` inside the same database transaction as `warehouse_receipts` using `receipt.snapshot_id`, making contradictory snapshot links impossible. |
| **Receipt Attribute Agreement** | **Application-Level Rule** | Before inserting a receipt, the service verifies `receipt.warehouse_id === snapshot.warehouse_id`, `receipt.sku === snapshot.sku`, and `receipt.unit === snapshot.unit` (rejecting mismatches with `422 SNAPSHOT_ATTRIBUTE_MISMATCH` and logging to `ingestion_submissions`). |
| **Non-Negative Quantities** | **Database (`CHECK`)** + **Application** | `CHECK (reported_quantity >= 0)` and `CHECK (received_quantity >= 0)` block negative counts at both API validation and storage layers. |
| **Two-Layer Duplicate Submission Control** | **Database (`PRIMARY KEY` / `UNIQUE`)** + **Application** | `idempotency_records(idempotency_key)` replays identical transport retries (`200 OK`) and rejects altered payloads (`409 Conflict`), while `UNIQUE (supplier_id, source_message_id)` and `UNIQUE (warehouse_id, source_message_id)` prevent double-counting when upstream systems re-deliver an existing message under a new `Idempotency-Key`. |
| **Follow-Up State Initialization** | **Application + Database (`CHECK`)** | When `variance_quantity === 0`, `follow_up_status` is set to `'NOT_REQUIRED'`; when `variance_quantity !== 0`, `follow_up_status` is initialized to `'OPEN'` and transitions `'OPEN' -> 'IN_REVIEW' -> 'RESOLVED'` without mutating `variance_quantity`. |
---
## 5. Query-Oriented Operational Indexes
To support high-frequency operational lookups without full table scans, three targeted indexes are defined:
| Proposed Index Name | Table & Columns | Operational Query Supported & Justification |
| :--- | :--- | :--- |
| **`idx_snapshots_supplier_sku_latest`** | `supplier_stock_snapshots (supplier_id, sku, submitted_at DESC, created_at DESC)` | **Find a supplier's latest snapshot for a product:** Equality predicates on `(supplier_id, sku)` narrow directly to one supplier-product partition, while pre-sorting by `submitted_at DESC, created_at DESC` satisfies `ORDER BY submitted_at DESC LIMIT 1` via an index-only/top-N scan without sorting. |
| **`idx_receipts_warehouse_external_ref`** | `warehouse_receipts (warehouse_id, source_message_id)` *(backing `UNIQUE` constraint)* | **Find a warehouse receipt by external reference:** Warehouse operators and WMS integrations query receipts using `(warehouse_id, source_message_id)`. A composite B-tree index on `(warehouse_id, source_message_id)` provides `O(log n)` point lookups and simultaneously enforces business-message uniqueness per warehouse. |
| **`idx_reconciliation_unresolved_followup`** | `reconciliation_results (follow_up_status, reconciled_at ASC) WHERE follow_up_status IN ('OPEN', 'IN_REVIEW')` | **List unresolved discrepancy follow-up items in FIFO order:** Operations teams filter by `follow_up_status IN ('OPEN', 'IN_REVIEW')` ordered by oldest `reconciled_at ASC`. A partial composite index excludes `NOT_REQUIRED` and `RESOLVED` rows, keeping the index compact and fast as historical volume grows. |
---
## 6. Worked Traceability Walkthroughs
### 6.1 Accepted Discrepancy & Completed Follow-Up (`sup_gvp_001` -> `wh_ndc_014`)
1. **Master Records:**
   - `suppliers`: `supplier_id = sup_gvp_001` (`Green Valley Produce`, `status = ACTIVE`)
   - `products`: `sku = sku_tomato_roma_crate` (`Roma Tomatoes - Standard Crate`, `default_unit = crates`, `status = ACTIVE`)
2. **Accepted Supplier Snapshot:**
   - `ingestion_submissions`: `sub_001` recorded as `processing_status = ACCEPTED`, `http_status = 201`, `linked_resource_id = snap_20261209_0042`.
   - `supplier_stock_snapshots`: `snapshot_id = snap_20261209_0042`, `supplier_id = sup_gvp_001`, `sku = sku_tomato_roma_crate`, `source_message_id = msg_gvp_20261209_001`, `reported_quantity = 240`, `submitted_at = 2026-12-09T06:30:00Z`, `status = PENDING_RECEIPT`.
3. **Accepted Warehouse Receipt:**
   - `ingestion_submissions`: `sub_002` recorded as `processing_status = ACCEPTED`, `http_status = 201`, `linked_resource_id = rcpt_20261209_0118`.
   - `warehouse_receipts`: `receipt_id = rcpt_20261209_0118`, `snapshot_id = snap_20261209_0042`, `warehouse_id = wh_ndc_014`, `source_message_id = msg_ndc_20261209_088`, `sku = sku_tomato_roma_crate`, `received_quantity = 210`, `received_at = 2026-12-09T11:15:00Z`.
4. **Reconciliation Result & Follow-Up Lifecycle:**
   - **Initial Creation (`2026-12-09T11:15:01Z`):** `reconciliation_results` inserts `reconciliation_id = rec_20261209_0089` with `(receipt_id = rcpt_20261209_0118, snapshot_id = snap_20261209_0042)`, `reported_quantity = 240`, `received_quantity = 210`, `variance_quantity = -30`, `status = DISCREPANCY_SHORTAGE`, and `follow_up_status = OPEN`. Parent snapshot `snap_20261209_0042` updates to `status = RECONCILED`.
   - **Investigation & Completion (`2026-12-09T14:20:00Z`):** Operator `ops_reviewer_07` investigates and updates `follow_up_status = RESOLVED`, `resolved_by = ops_reviewer_07`, `resolution_notes = "30 crates damaged in transit; supplier credit memo #CM-409 issued"`, `resolved_at = 2026-12-09T14:20:00Z`. The original `reported_quantity = 240`, `received_quantity = 210`, `variance_quantity = -30`, and `status = DISCREPANCY_SHORTAGE` remain permanently preserved for audit traceability.
### 6.2 Rejected Submission Walkthrough (Unknown Product SKU)
1. **Inbound Request:** Supplier `sup_gvp_001` submits `POST /api/v1/supplier-snapshots` with `sourceMessageId = msg_gvp_20261209_999` and unregistered `sku = sku_unknown_heirloom_box` (`Idempotency-Key = idem_gvp_bad_01`).
2. **Validation & Rejection:** Master lookup against `products(sku)` fails. HarvestLedger rejects the request with `HTTP 400 Bad Request` (`UNKNOWN_PRODUCT_SKU`).
3. **Audit Visibility:** No row is written to `supplier_stock_snapshots`, while `ingestion_submissions` persists `submission_id = sub_003` with `actor_id = sup_gvp_001`, `source_message_id = msg_gvp_20261209_999`, `processing_status = REJECTED`, `http_status = 400`, `rejection_code = UNKNOWN_PRODUCT_SKU`, `rejection_reason = "SKU sku_unknown_heirloom_box is not registered in products catalog"`, and `received_at = 2026-12-09T12:05:00Z`, allowing operations to diagnose and explain why the supplier's snapshot never appeared.
