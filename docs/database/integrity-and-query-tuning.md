# Integrity Constraints, Operational Query Tuning & Fault Diagnosis
## 1. Deliberate Integrity Constraints & Timestamp Invariants (`0004_integrity_and_operational_indexes.sql`)
| Table | Constraint / Check | Invariant Protected |
| :--- | :--- | :--- |
| **`warehouse_receipts`** | `uq_receipts_source_message_id` (`UNIQUE (source_message_id)`) | Prevents duplicate warehouse dock message ingestion even if retried with a different `external_receipt_ref`. |
| **`inventory_ledger_entries`** | `uq_inventory_ledger_source_message_effect` (`UNIQUE (source_message_id, effect_type)`) | Guarantees each inbound or reversal message produces at most one ledger delta per effect type. |
| **`stock_snapshots`** | `chk_snapshots_reported_quantity_non_negative`, `chk_snapshots_created_after_submitted` | Enforces `reported_quantity >= 0` and prevents `created_at < submitted_at` clock anomalies. |
| **`warehouse_receipts`** | `chk_receipts_received_quantity_positive`, `chk_receipts_created_after_received` | Enforces `received_quantity >= 1` and chronological `created_at >= received_at`. |
| **`reconciliation_results`** | `chk_reconciliation_quantities_valid`, `chk_reconciliation_updated_after_created` | Enforces `reported_quantity >= 0`, `received_quantity >= 1`, and `updated_at >= created_at`. |
| **Master & Membership Tables** | `chk_suppliers_updated_after_created`, `chk_products_updated_after_created`, `chk_supplier_products_updated_after_created` | Enforces `updated_at >= created_at` across all reference records. |
## 2. Targeted Operational Query Paths & Supporting Indexes
1. **Source-Message Lookup:** `idx_snapshots_source_message_id`, `uq_receipts_source_message_id`, and `idx_ledger_source_message_id`.
2. **Supplier-and-Event-Time Searches:** `idx_snapshots_supplier_submitted_at` (`supplier_id, submitted_at DESC`) and `idx_receipts_supplier_received_at` (`supplier_id, received_at DESC`).
3. **Receipt Lookup:** `idx_receipts_warehouse_received_at` (`warehouse_id, received_at DESC`) and `idx_receipts_snapshot_id` (`snapshot_id`).
4. **Unresolved Reconciliation Review:** Partial index `idx_reconciliation_unresolved_review` on `reconciliation_results (follow_up_status, created_at DESC) WHERE status <> 'MATCHED' AND follow_up_status IN ('OPEN', 'IN_REVIEW')`.
## 3. Diagnosed Schema Fault & Query-Plan Evidence
### 3.1 Fault 1: Duplicate Warehouse Receipt Ingestion via Missing `UNIQUE (source_message_id)`
- **Observed Behaviour:** Before `0004`, `warehouse_receipts` only enforced `UNIQUE (supplier_id, external_receipt_ref)`. When a warehouse gateway retried delivery of the same dock message (`source_message_id = 'msg_ndc_20261209_088'`) with a newly generated `external_receipt_ref` (`'ext_rcpt_retry_999'`), PostgreSQL accepted a second receipt row (`rcpt_fault_dup_msg`) for the same physical dock event.
- **Root Cause:** `source_message_id` on `warehouse_receipts` was an unindexed, non-unique `VARCHAR(128)` column rather than an enforced message-identity boundary.
- **Selected Correction:** Added `uq_receipts_source_message_id UNIQUE (source_message_id)` on `warehouse_receipts` (and `uq_inventory_ledger_source_message_effect` on `inventory_ledger_entries`), rejecting duplicate source messages with SQLSTATE `23505` and providing an O(log N) unique B-tree index.
- **Regression Evidence:** Verified in `tests/operational-query-tuning.test.ts` on PostgreSQL 16 (`harvestledger_test`) that pre-`0004` allows the duplicate `source_message_id` insert while post-`0004` rejects it with `code: '23505'`, `constraint: 'uq_receipts_source_message_id'`.
### 3.2 Fault 2: Sequential Scan on Supplier-and-Time Receipt Window Queries Under Volume
- **Observed Behaviour:** Under representative synthetic volume (`2,500` rows), filtering `warehouse_receipts` by `supplier_id` and a `received_at` window executed a `Seq Scan` before `0004`.
- **Root Cause:** No composite index led with `(supplier_id, received_at DESC)`.
- **Selected Correction:** Added `idx_receipts_supplier_received_at` and `idx_snapshots_supplier_submitted_at`.
- **Regression Evidence:** Verified via `EXPLAIN (FORMAT JSON)` on `2,500` synthetic rows in `tests/operational-query-tuning.test.ts` that PostgreSQL 16 selects `idx_receipts_supplier_received_at`, `uq_receipts_source_message_id`, and `idx_reconciliation_unresolved_review`.
## 4. Trade-Off: Database Constraints vs. Future Application Duplicate Policy
- **Database Protection Now (Stable Identity Boundaries):** Transport message identity (`(supplier_id, source_message_id)` on snapshots, `source_message_id` on receipts, `(source_message_id, effect_type)` on ledger entries), external dock reference (`(supplier_id, external_receipt_ref)`), and one-to-one receipt reconciliation (`receipt_id`).
- **Future Application Duplicate Policy (Cross-Message Business Interpretation):** Whether a *new* `source_message_id` supersedes an earlier open snapshot (`SUPERSEDED`), whether multiple distinct receipts split one shipment, or whether a variance requires a compensating `ADJUSTMENT_REVERSAL` or tolerance waiver.
### 3.2 Fault 2: Sequential Scan on Supplier-and-Time Receipt Window Queries Under Volume
- **Observed Behaviour:** Under representative synthetic volume (`2,500` rows), filtering `warehouse_receipts` by `supplier_id` and a `received_at` window executed a `Seq Scan` before `0004`.
- **Root Cause:** No composite index led with `(supplier_id, received_at DESC)`.
- **Selected Correction:** Added `idx_receipts_supplier_received_at` and `idx_snapshots_supplier_submitted_at`.
- **Regression Evidence:** Verified via `EXPLAIN (FORMAT JSON)` on `2,500` synthetic rows in `tests/operational-query-tuning.test.ts` that PostgreSQL 16 selects `idx_receipts_supplier_received_at`, `uq_receipts_source_message_id`, and `idx_reconciliation_unresolved_review`.
## 4. Trade-Off: Database Constraints vs. Future Application Duplicate Policy
- **Database Protection Now (Stable Identity Boundaries):** Transport message identity (`(supplier_id, source_message_id)` on snapshots, `source_message_id` on receipts, `(source_message_id, effect_type)` on ledger entries), external dock reference (`(supplier_id, external_receipt_ref)`), and one-to-one receipt reconciliation (`receipt_id`).
- **Future Application Duplicate Policy (Cross-Message Business Interpretation):** Whether a *new* `source_message_id` supersedes an earlier open snapshot (`SUPERSEDED`), whether multiple distinct receipts split one shipment, or whether a variance requires a compensating `ADJUSTMENT_REVERSAL` or tolerance waiver.

