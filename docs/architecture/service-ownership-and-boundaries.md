# Service Ownership and Bounded Context: HarvestLedger Supplier Stock Exchange
## 1. Purpose and Bounded Service Scope
The **HarvestLedger Supplier Stock Exchange** backend is an auditable coordination and reconciliation service connecting agricultural suppliers with regional distribution warehouses. Its core responsibility is to ingest reported supplier stock snapshots, record physical warehouse intake receipts, compare reported versus received quantities, and emit deterministic reconciliation results.
### What This Service Owns (In Scope)
- **Supplier Stock Snapshots:** Recording immutable, timestamped declarations of available produce submitted by suppliers.
- **Warehouse Intake Receipts:** Recording verified physical quantities received and logged at a destination distribution centre.
- **Reconciliation Engine & Results:** Computing exact quantity variances (`received_qty - reported_qty`), classifying match states (`MATCHED`, `DISCREPANCY_SHORTAGE`, `DISCREPANCY_OVERAGE`), and persisting auditable reconciliation records.
- **Reconciliation Query APIs:** Exposing validated HTTP endpoints for supplier integrations, warehouse operators, and reconciliation operations.
### Explicit Exclusions (Out of Scope)
To prevent the service from becoming an unbounded ERP or warehouse platform, the following responsibilities remain strictly outside this service:
- **Supplier Planning:** Crop planting schedules, harvest yield forecasting, and internal supplier ERP planning remain within the supplier's system.
- **Warehouse Scanning Hardware & Floor Operations:** Barcode/RFID scanner drivers, dock door scheduling, bin put-away, and cold-storage telemetry belong to the warehouse management system (WMS) and physical hardware.
- **Order Management & Pricing:** Purchase order creation, dynamic commodity pricing, contract negotiation, and financial invoicing remain in external procurement and finance systems.
- **Enterprise-Wide Inventory Allocation:** Cross-warehouse transfers, retail replenishment, and global inventory allocation belong to downstream supply-chain planning systems.
---
## 2. Actors and System Boundaries
| Actor / System | Role & Boundary | Data Sent to HarvestLedger | Data Consumed from HarvestLedger |
| :--- | :--- | :--- | :--- |
| **Supplier Integration** (e.g., Green Valley Produce) | External upstream producer system reporting harvested stock ready for intake. | Supplier stock snapshot (`supplier_id`, `snapshot_id`, `sku`, `reported_qty`, `unit`, `submitted_at`). | Snapshot ingestion confirmation and reconciliation discrepancy status. |
| **Warehouse Integration / Operator** (e.g., Northside Distribution Centre) | External WMS or dock operator recording physical goods counted upon arrival. | Warehouse receipt (`warehouse_id`, `receipt_id`, `snapshot_id`, `sku`, `received_qty`, `received_at`). | Receipt confirmation and flagged variance alerts for dock review. |
| **HarvestLedger Backend Service** | System of record for intake coordination and quantity reconciliation. | Receives snapshots and receipts over validated REST APIs; persists relational records in PostgreSQL. | Produces immutable reconciliation results (`variance_qty`, `status`, `reconciled_at`). |
| **Reconciliation Operations** | Operational reviewers investigating flagged variances and resolving intake disputes. | Audit acknowledgments and dispute notes (future sprint). | Discrepancy reports, variance metrics, and full audit trail linking snapshot to receipt. |
---
## 3. End-to-End Data Flow
```text
[Supplier Integration]                 [HarvestLedger Backend]                [Warehouse Operator]
         |                                        |                                     |
         |--- 1. POST Stock Snapshot ------------>|                                     |
         |    (240 crates tomatoes)               | Persist Snapshot                    |
         |<-- 201 Created (snapshot_id) ----------| (Status: PENDING_RECEIPT)           |
         |                                        |                                     |
         |                                        |<-- 2. POST Warehouse Receipt -------|
         |                                        |    (210 crates tomatoes)            |
         |                                        | Persist Receipt                     |
         |                                        |                                     |
         |                                        |--- 3. Run Reconciliation ---------->|
         |                                        |    Compare 210 vs 240               |
         |                                        |    Variance: -30 crates (SHORTAGE)  |
         |<-- 4. Query Reconciliation Result -----|---> Expose Result to Ops & Dock ----|
```
1. **Snapshot Submission:** The supplier integration submits a stock snapshot declaring available produce prepared for delivery. HarvestLedger validates the payload schema, persists the snapshot, and marks it awaiting physical receipt.
2. **Warehouse Receipt Capture:** When the shipment arrives at the distribution centre, the warehouse integration or dock operator submits a physical intake receipt referencing the supplier snapshot.
3. **Deterministic Reconciliation:** Upon recording the receipt, the backend compares `received_qty` against `reported_qty` for the matching `snapshot_id` and `sku`, generating a reconciliation record with the exact variance and classification.
4. **Operational Visibility:** Both the supplier integration and reconciliation operations query the reconciliation result to inspect whether the shipment matched or requires discrepancy review.
---
## 4. Concrete Scenario: Green Valley Produce & Northside Distribution Centre
To illustrate the service boundary in practice, consider a fresh tomato delivery from **Green Valley Produce** to **Northside Distribution Centre** using synthetic identifiers:
### Step 1: Supplier Stock Snapshot
- **Supplier:** Green Valley Produce (`sup_gvp_001`)
- **Snapshot ID:** `snap_20261209_0042`
- **Commodity / SKU:** Roma Tomatoes (`sku_tomato_roma_crate`)
- **Reported Quantity:** `240` crates
- **Boundary Rule:** HarvestLedger records that `sup_gvp_001` declared `240` crates at `2026-12-09T06:30:00Z`. It does not perform farm harvest planning or manage transport dispatch.
### Step 2: Warehouse Physical Receipt
- **Warehouse:** Northside Distribution Centre (`wh_ndc_014`)
- **Receipt ID:** `rcpt_20261209_0118`
- **Linked Snapshot ID:** `snap_20261209_0042`
- **Received Quantity:** `210` crates
- **Boundary Rule:** A dock operator at `wh_ndc_014` counts `210` intact crates using warehouse scanning equipment and submits the count at `2026-12-09T11:15:00Z`. HarvestLedger records the `210`-crate figure without controlling warehouse scanner hardware or cold-room bin allocation.
### Step 3: Reconciliation Result
- **Reconciliation ID:** `rec_20261209_0089`
- **Comparison:** `210` received crates vs. `240` reported crates
- **Computed Variance:** `-30` crates (`received_qty - reported_qty`)
- **Outcome Status:** `DISCREPANCY_SHORTAGE`
- **Boundary Rule:** HarvestLedger persists `rec_20261209_0089` linking `snap_20261209_0042` and `rcpt_20261209_0118`, exposing the `30`-crate discrepancy to **Reconciliation Operations** and **Green Valley Produce**. Invoice adjustments and enterprise-wide inventory reallocation remain outside HarvestLedger in external procurement and planning systems.
---
## 5. Integration Assumptions and Constraints
To make expectations between supplier integrations, warehouse systems, and the HarvestLedger backend explicit before designing database tables and API schemas, the service relies on four key integration assumptions and constraints:
1. **Shared Canonical Product Identifiers (`sku`) and Unit of Measure (`unit`)**
   - **Assumption / Constraint:** Supplier systems and warehouse integrations must agree on canonical product codes (e.g., `sku_tomato_roma_crate`) and count units (`crates`) prior to submitting records; HarvestLedger does not perform fuzzy name matching or unit conversion (such as kilograms to crates).
   - **Impact on API & Data Model:** Incoming snapshot and receipt payloads must validate `sku` and `unit` as required, non-empty identifiers, and reconciliation matching must enforce exact `(snapshot_id, sku)` equality before computing `received_qty - reported_qty`.
2. **Source-Supplied UTC Timestamps (`submitted_at` and `received_at`)**
   - **Assumption / Constraint:** Connected supplier and warehouse systems are responsible for capturing accurate event timestamps in ISO-8601 UTC format at the time stock is declared or counted at the dock, rather than relying solely on when the HTTP request reaches the server.
   - **Impact on API & Data Model:** API validation must require valid ISO-8601 timestamp strings on both snapshots and receipts, and the PostgreSQL schema must store `submitted_at` and `received_at` as `TIMESTAMPTZ` columns alongside server ingestion timestamps (`created_at`) to preserve an accurate operational timeline.
3. **Snapshot-First Referential Linkage (`snapshot_id` on Receipts)**
   - **Assumption / Constraint:** Every warehouse intake receipt must reference an existing supplier stock snapshot via `snapshot_id`; unscheduled or unlinked warehouse arrivals cannot be automatically reconciled until a corresponding snapshot exists.
   - **Impact on API & Data Model:** The `POST` warehouse receipt endpoint must validate that `snapshot_id` exists (returning `404` or `422` if missing), and the relational data model must enforce a foreign-key constraint from warehouse receipts to supplier stock snapshots.
4. **Idempotent Retry Handling for Duplicate Submissions**
   - **Assumption / Constraint:** Network timeouts at rural supplier sites or warehouse loading docks may cause external integrations to retry identical `POST` requests for the same snapshot or receipt.
   - **Impact on API & Data Model:** External submission identifiers (or an `Idempotency-Key` header) must be constrained as `UNIQUE` in PostgreSQL so repeated retries return the existing stored record safely rather than creating duplicate snapshots, double-counted receipts, or false overage reconciliations.
