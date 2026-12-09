# Traceable Reconciliation Data Model
> **Scope Note:** This document defines the logical and relational data model for the HarvestLedger Supplier Stock Exchange prior to generating database migration scripts. No SQL migration files are created in this task.
---
## 1. Traceability Principles
Every persisted record in HarvestLedger is modeled so operations and auditors can trace any quantity discrepancy back to the exact upstream sender, event timestamp, and ingestion request:
1. **Sender & Correlation Lineage:** Every inbound record stores both the canonical external actor ID (`supplier_id` or `warehouse_id`) and the upstream message ID (`source_message_id`), alongside the HTTP `idempotency_key` used during transport.
2. **Dual Timestamps (Event Time vs. Ingestion Time):** Every record distinguishes **when the business/physical event happened** at the source (`submitted_at`, `received_at`) from **when HarvestLedger recorded it** (`created_at`, `reconciled_at`), stored in UTC (`TIMESTAMPTZ`).
3. **Explicit Operational Statuses:** Clear lifecycle statuses (`PENDING_RECEIPT`, `RECONCILED`, `MATCHED`, `DISCREPANCY_SHORTAGE`, `DISCREPANCY_OVERAGE`) tell reconciliation operations immediately which records are awaiting arrival and which require investigation.
4. **Immutable Audit Trail:** Snapshots, receipts, and reconciliation outcomes are append-only facts—variances are preserved as explicit signed integers (`received_quantity - reported_quantity`) rather than overwriting reported supplier counts.
---
## 2. Entity-Relationship Overview
    supplier_stock_snapshots (1) ----< (N) warehouse_receipts
            |                                       |
            | (1)                                   | (1)
            +----------> (N) reconciliation_results <+
    idempotency_records (standalone HTTP transport deduplication log)
---
## 3. Entity Definitions & Field Specifications
### 3.1 `supplier_stock_snapshots`
Stores immutable stock declarations submitted by a supplier system prior to or upon dispatch.
| Column | Type | Null | Constraint / Default | Traceability Role |
| :--- | :--- | :--- | :--- | :--- |
| `snapshot_id` | `VARCHAR(64)` | NO | `PRIMARY KEY` | Internal canonical snapshot identifier (e.g., `snap_20261209_0042`). |
| `source_message_id` | `VARCHAR(128)` | NO | `UNIQUE (supplier_id, source_message_id)` | Links the record to the exact upstream supplier message. |
| `supplier_id` | `VARCHAR(64)` | NO | `INDEX` | Identifies the sending supplier organization (e.g., `sup_gvp_001`). |
| `warehouse_id` | `VARCHAR(64)` | NO | `INDEX` | Identifies the intended destination warehouse (e.g., `wh_ndc_014`). |
| `sku` | `VARCHAR(64)` | NO | `INDEX` | Canonical product identifier (e.g., `sku_tomato_roma_crate`). |
| `unit` | `VARCHAR(32)` | NO | Not empty | Unit of measure (`crates`). |
| `reported_quantity` | `INTEGER` | NO | `CHECK (reported_quantity >= 0)` | Declared physical quantity reported by the supplier. |
| `submitted_at` | `TIMESTAMPTZ` | NO | Source event timestamp | Tells operations **when the supplier recorded the stock** in UTC. |
| `status` | `VARCHAR(32)` | NO | `DEFAULT 'PENDING_RECEIPT'` | Operational lifecycle state (`PENDING_RECEIPT`, `RECONCILED`). |
| `created_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Tells auditors **when HarvestLedger ingested the snapshot** in UTC. |
### 3.2 `warehouse_receipts`
Stores verified physical intake counts submitted by a warehouse integration or dock operator.
| Column | Type | Null | Constraint / Default | Traceability Role |
| :--- | :--- | :--- | :--- | :--- |
| `receipt_id` | `VARCHAR(64)` | NO | `PRIMARY KEY` | Internal canonical receipt identifier (e.g., `rcpt_20261209_0118`). |
| `snapshot_id` | `VARCHAR(64)` | NO | `FOREIGN KEY -> supplier_stock_snapshots(snapshot_id)` | Links the physical dock receipt directly to the originating supplier snapshot. |
| `source_message_id` | `VARCHAR(128)` | NO | `UNIQUE (warehouse_id, source_message_id)` | Links the receipt to the exact upstream warehouse message. |
| `warehouse_id` | `VARCHAR(64)` | NO | `INDEX` | Identifies the receiving warehouse (`wh_ndc_014`); must match snapshot `warehouse_id`. |
| `sku` | `VARCHAR(64)` | NO | Not empty | Canonical product identifier; must match snapshot `sku`. |
| `unit` | `VARCHAR(32)` | NO | Not empty | Unit of measure; must match snapshot `unit`. |
| `received_quantity` | `INTEGER` | NO | `CHECK (received_quantity >= 0)` | Verified physical quantity counted at the warehouse dock. |
| `received_at` | `TIMESTAMPTZ` | NO | Source event timestamp | Tells operations **when the dock count occurred** in UTC. |
| `created_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Tells auditors **when HarvestLedger ingested the receipt** in UTC. |
### 3.3 `reconciliation_results`
Stores the deterministic comparison output produced when a warehouse receipt is evaluated against its linked supplier snapshot.
| Column | Type | Null | Constraint / Default | Traceability Role |
| :--- | :--- | :--- | :--- | :--- |
| `reconciliation_id` | `VARCHAR(64)` | NO | `PRIMARY KEY` | Internal canonical reconciliation identifier (e.g., `rec_20261209_0089`). |
| `snapshot_id` | `VARCHAR(64)` | NO | `FOREIGN KEY -> supplier_stock_snapshots(snapshot_id)` | Links the audit result back to the supplier's declared stock snapshot. |
| `receipt_id` | `VARCHAR(64)` | NO | `UNIQUE, FOREIGN KEY -> warehouse_receipts(receipt_id)` | Ensures each warehouse receipt produces exactly one deterministic reconciliation outcome. |
| `sku` | `VARCHAR(64)` | NO | Not empty | Product identifier evaluated during reconciliation. |
| `unit` | `VARCHAR(32)` | NO | Not empty | Unit of measure evaluated during reconciliation. |
| `reported_quantity` | `INTEGER` | NO | `CHECK (reported_quantity >= 0)` | Point-in-time copy of snapshot `reported_quantity` for self-contained audit reporting. |
| `received_quantity` | `INTEGER` | NO | `CHECK (received_quantity >= 0)` | Point-in-time copy of receipt `received_quantity`. |
| `variance_quantity` | `INTEGER` | NO | `received_quantity - reported_quantity` | Signed discrepancy (`0` = exact match, `< 0` = shortage, `> 0` = overage). |
| `status` | `VARCHAR(32)` | NO | `CHECK (status IN ('MATCHED', 'DISCREPANCY_SHORTAGE', 'DISCREPANCY_OVERAGE'))` | Tells operations immediately whether to close intake or investigate a variance. |
| `reconciled_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Timestamp when reconciliation was computed and persisted in UTC. |
### 3.4 `idempotency_records`
Tracks HTTP `Idempotency-Key` headers separately from upstream `source_message_id` values so transport retries replay safely without duplicating domain records.
| Column | Type | Null | Constraint / Default | Traceability Role |
| :--- | :--- | :--- | :--- | :--- |
| `idempotency_key` | `VARCHAR(128)` | NO | `PRIMARY KEY` | Client-supplied `Idempotency-Key` HTTP header value. |
| `endpoint` | `VARCHAR(128)` | NO | Not empty | Target route (e.g., `POST /api/v1/supplier-snapshots`). |
| `request_fingerprint` | `CHAR(64)` | NO | SHA-256 hex digest | Canonical hash of the normalized request payload to detect conflicting key reuse (`409 Conflict`). |
| `response_status` | `INTEGER` | NO | HTTP status (`201`) | Original HTTP status code stored upon initial execution. |
| `response_body` | `JSONB` | NO | Serialized JSON | Exact response payload replayed (`200 OK`) on transport retries. |
| `resource_id` | `VARCHAR(64)` | NO | Not empty | Links the transport attempt to the created `snapshot_id` or `receipt_id`. |
| `created_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Timestamp when the initial HTTP request was processed. |
---
## 4. Integrity & Traceability Rules
1. **Two-Layer Deduplication:**
   - **Transport Layer (`idempotency_records.idempotency_key`):** Replays identical retries (`200 OK`) and rejects payload tampering (`409 Conflict`).
   - **Business Message Layer (`UNIQUE (supplier_id, source_message_id)` and `UNIQUE (warehouse_id, source_message_id)`):** Prevents double-counting if an upstream batch job re-delivers the same message under a new `Idempotency-Key`.
2. **Referential Integrity & Attribute Consistency:**
   - A `warehouse_receipts` row cannot exist without a valid `snapshot_id` (`FOREIGN KEY`).
   - Application validation enforces that `warehouse_id`, `sku`, and `unit` on the receipt match the parent snapshot before persisting.
3. **Deterministic Variance Classification:**
   - `variance_quantity = received_quantity - reported_quantity`
   - `variance_quantity === 0` -> `status = 'MATCHED'`
   - `variance_quantity < 0` -> `status = 'DISCREPANCY_SHORTAGE'`
   - `variance_quantity > 0` -> `status = 'DISCREPANCY_OVERAGE'`
---
## 5. Concrete Traceability Walkthrough (Green Valley Produce Discrepancy)
| Stage | Entity & Primary Key | Sender & Upstream Link | Timestamps (Event vs. Ingestion) | Quantities & Operational Status |
| :--- | :--- | :--- | :--- | :--- |
| **1. Supplier Snapshot** | `supplier_stock_snapshots`<br>`snapshot_id = snap_20261209_0042` | `supplier_id = sup_gvp_001`<br>`source_message_id = msg_gvp_20261209_001` | `submitted_at = 2026-12-09T06:30:00Z`<br>`created_at = 2026-12-09T06:30:02Z` | `reported_quantity = 240` crates<br>`status = PENDING_RECEIPT` -> `RECONCILED` |
| **2. Warehouse Receipt** | `warehouse_receipts`<br>`receipt_id = rcpt_20261209_0118` | `warehouse_id = wh_ndc_014`<br>`source_message_id = msg_ndc_20261209_088`<br>`snapshot_id = snap_20261209_0042` | `received_at = 2026-12-09T11:15:00Z`<br>`created_at = 2026-12-09T11:15:01Z` | `received_quantity = 210` crates |
| **3. Reconciliation Outcome** | `reconciliation_results`<br>`reconciliation_id = rec_20261209_0089` | `snapshot_id = snap_20261209_0042`<br>`receipt_id = rcpt_20261209_0118` | `reconciled_at = 2026-12-09T11:15:01Z` | `reported = 240`, `received = 210`<br>`variance_quantity = -30`<br>`status = DISCREPANCY_SHORTAGE` |
