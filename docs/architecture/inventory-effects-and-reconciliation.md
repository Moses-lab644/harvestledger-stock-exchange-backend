# Inventory Effects, Reconciliation Results & Processing-State Evidence
## 1. Separation of Operational Records & Indirect Relationships
HarvestLedger models **warehouse receipts**, **inventory effects**, and **reconciliation results** as separate durable tables so receipt acceptance, stock movement, and reconciliation outcomes can be audited independently:
| Entity / Table | Operational Responsibility | Keys, Audit Timestamps & Constraints |
| :--- | :--- | :--- |
| **`warehouse_receipts`** | Records accepted physical dock intake (`received_quantity >= 1`, `source_message_id`, `external_receipt_ref`). | Links directly to `stock_snapshots(snapshot_id)` and `supplier_products(supplier_id, sku)` -> `suppliers` & `products`. |
| **`inventory_ledger_entries`** | Durable record of signed warehouse stock quantity changes (`quantity_delta <> 0`: positive `RECEIPT_INTAKE`, negative `ADJUSTMENT_REVERSAL`). | `UNIQUE (receipt_id, effect_type)`, `effect_status` IN `('PENDING_POSTING', 'POSTED', 'REVERSED')`, `source_message_id`, `posted_at`, `created_at`, `updated_at`. |
| **`reconciliation_results`** | Durable comparison between supplier expectation (`reported_quantity`) and accepted warehouse intake (`received_quantity`). | `UNIQUE (receipt_id)`, `CHECK (variance_quantity = received_quantity - reported_quantity)`, `status` IN `('MATCHED', 'DISCREPANCY_SHORTAGE', 'DISCREPANCY_OVERAGE')`, `processing_state` IN `('PENDING_RECONCILIATION', 'COMPLETED', 'FAILED')`, `follow_up_status`, `created_at`, `updated_at`. |
- **Following Indirect Relationships:** Neither `inventory_ledger_entries` nor `reconciliation_results` duplicates `supplier_id`; both join through `receipt_id -> warehouse_receipts` (and `snapshot_id -> stock_snapshots`) to resolve `suppliers` and `products`.
- **Maintaining `updated_at`:** Both operational tables carry `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` and `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`. Later application workflows set `updated_at = NOW()` whenever advancing `effect_status`, `processing_state`, or `follow_up_status`.
## 2. Database vs. Application Workflow Responsibility Boundary
### 2.1 Structural & Basic Value Invariants Enforced by PostgreSQL
- **Referential Integrity (`23503`):** Every inventory effect references an existing `warehouse_receipts(receipt_id)` and `products(sku)`; every reconciliation result references an existing `(receipt_id, snapshot_id)` pair in `warehouse_receipts`.
- **Uniqueness Boundary (`23505`):** `UNIQUE (receipt_id, effect_type)` prevents duplicate `RECEIPT_INTAKE` effects on the same receipt while permitting a distinct `ADJUSTMENT_REVERSAL` row; `UNIQUE (receipt_id)` ensures at most one active reconciliation result per receipt.
- **Signed Quantity & Variance Arithmetic (`23514`):** PostgreSQL enforces `quantity_delta > 0` for `RECEIPT_INTAKE`, `quantity_delta < 0` for `ADJUSTMENT_REVERSAL`, and `variance_quantity = received_quantity - reported_quantity` (allowing valid shortages `< 0`, matches `= 0`, and overages `> 0` while rejecting inconsistent variance values).
### 2.2 Five Decisions Owned by Later Application Workflows
1. **Snapshot Selection:** Choosing which open supplier `stock_snapshots` row (`PENDING_RECEIPT`) matches an arriving warehouse receipt.
2. **Matching:** Determining how supplier expectations and physical dock receipts pair across partial deliveries or multi-message sequences.
3. **Tolerance Calculation:** Evaluating whether a non-zero `variance_quantity` falls within an acceptable shrinkage/overage threshold before escalating or resolving follow-up.
4. **Stale-Data Handling:** Detecting late-arriving supplier snapshots, delayed receipts past expected intake windows, or superseded upstream messages.
5. **Status Transitions:** Advancing `effect_status` (`PENDING_POSTING` -> `POSTED` -> `REVERSED`), `processing_state` (`PENDING_RECONCILIATION` -> `COMPLETED` / `FAILED`), and `follow_up_status` (`OPEN` -> `IN_REVIEW` -> `RESOLVED`), updating `updated_at = NOW()` on every transition.
## 3. How Operations Staff Identify Open Variances & Incomplete Processing
- **Open Variances:** Staff query `reconciliation_results WHERE status <> 'MATCHED' AND follow_up_status IN ('OPEN', 'IN_REVIEW')` joined to `warehouse_receipts`, `stock_snapshots`, `suppliers`, and `products` to inspect `reported_quantity`, `received_quantity`, `variance_quantity`, `created_at`, and `updated_at`.
- **Incomplete Processing (`inspectReceiptProcessingState`):** Inspecting `warehouse_receipts`, `inventory_ledger_entries.effect_status`, and `reconciliation_results.processing_state` separately surfaces `RECEIPT_ACCEPTED_EFFECT_MISSING`, `EFFECT_PENDING_POSTING`, `EFFECT_POSTED_RECONCILIATION_PENDING`, `RECONCILIATION_FAILED`, and `FULLY_RECONCILED`.
