# V1 API Schema Map & Migration Plan
## 1. Migration Execution Plan (`0001` -> `0004`)
HarvestLedger applies forward-only SQL migrations in lexicographical order via `npm run db:migrate` (`src/db/migrator.ts`), recording SHA-256 checksums in `schema_migrations`:
| Order | Migration File | Schema & Data Responsibility |
| :--- | :--- | :--- |
| **1** | `db/migrations/0001_initial_schema.sql` | Creates `suppliers`, `products`, `supplier_products`, `stock_snapshots`, `warehouse_receipts`, `inventory_ledger_entries`, and `reconciliation_results` with baseline PKs, FKs, and composite uniqueness. |
| **2** | `db/migrations/0002_seed_synthetic_domain.sql` | Seeds deterministic reference suppliers, SKUs, authorized supplier-product memberships, and baseline synthetic snapshot/receipt fixtures (`ON CONFLICT DO NOTHING`). |
| **3** | `db/migrations/0003_inventory_effects_and_reconciliation.sql` | Evolves `inventory_ledger_entries` (signed `quantity_delta`, `effect_type`, `effect_status`, `source_message_id`, `UNIQUE (receipt_id, effect_type)`, `created_at`, `updated_at`) and `reconciliation_results` (`chk_reconciliation_variance_math`, `processing_state`, `failure_reason`, `created_at`, `updated_at`). |
| **4** | `db/migrations/0004_integrity_and_operational_indexes.sql` | Enforces global `UNIQUE (source_message_id)` on `warehouse_receipts`, `UNIQUE (source_message_id, effect_type)` on `inventory_ledger_entries`, `length(btrim(...)) > 0` nonblank identifier checks, chronological timestamp checks, and operational B-tree/partial indexes. |
## 2. Version 1 API Contract to PostgreSQL Persistence Map
### 2.1 `POST /api/v1/stock-snapshots`
| V1 Contract Field / Header | Owning Table & Column | PostgreSQL Enforcement |
| :--- | :--- | :--- |
| `X-Source-Message-Id` / `sourceMessageId` | `stock_snapshots.source_message_id` | `NOT NULL`, `chk_snapshots_nonblank_ids`, `UNIQUE (supplier_id, source_message_id)` (`23505`), `idx_snapshots_source_message_id`. |
| `supplierId` | `stock_snapshots.supplier_id` | `REFERENCES suppliers(supplier_id)` & composite FK `(supplier_id, sku) REFERENCES supplier_products(supplier_id, sku)` (`23503`). |
| `sku` | `stock_snapshots.sku` | `REFERENCES products(sku)` & composite FK `(supplier_id, sku)` (`23503`). |
| `warehouseId` | `stock_snapshots.warehouse_id` | `NOT NULL`, `chk_snapshots_nonblank_ids` (`23514`). |
| `unit` | `stock_snapshots.unit` | `NOT NULL`, `chk_snapshots_nonblank_ids` (`23514`). |
| `reportedQuantity` | `stock_snapshots.reported_quantity` | `INTEGER NOT NULL CHECK (reported_quantity >= 0)` (`23514`). |
| `submittedAt` / `sourceVersion` | `stock_snapshots.submitted_at`, `source_version` | `TIMESTAMPTZ NOT NULL`, `created_at >= submitted_at` (`23514`), indexed via `(supplier_id, submitted_at DESC)`. |
### 2.2 `POST /api/v1/warehouse-receipts` & Downstream Operational Records
| V1 Contract Field / Downstream Entity | Owning Table & Column | PostgreSQL Enforcement |
| :--- | :--- | :--- |
| `X-Source-Message-Id` / `sourceMessageId` | `warehouse_receipts.source_message_id` | `NOT NULL`, `chk_receipts_nonblank_ids`, global `uq_receipts_source_message_id` (`23505`). |
| `externalReceiptRef` | `warehouse_receipts.external_receipt_ref` | `NOT NULL`, `chk_receipts_nonblank_ids`, `UNIQUE (supplier_id, external_receipt_ref)` (`23505`). |
| `snapshotId` | `warehouse_receipts.snapshot_id` | `REFERENCES stock_snapshots(snapshot_id)` (`23503`), `idx_receipts_snapshot_id`. |
| `supplierId` & `sku` | `warehouse_receipts.supplier_id`, `sku` | Composite FK `(supplier_id, sku) REFERENCES supplier_products(supplier_id, sku)` (`23503`). |
| `warehouseId` & `unit` | `warehouse_receipts.warehouse_id`, `unit` | `NOT NULL`, `chk_receipts_nonblank_ids` (`23514`). |
| `receivedQuantity` | `warehouse_receipts.received_quantity` | `INTEGER NOT NULL CHECK (received_quantity >= 1)` (`23514`). |
| `receivedAt` | `warehouse_receipts.received_at` | `TIMESTAMPTZ NOT NULL`, `created_at >= received_at` (`23514`), indexed via `(supplier_id, received_at DESC)`. |
| Authoritative Stock Effect | `inventory_ledger_entries` (`quantity_delta`, `effect_type`, `effect_status`) | `UNIQUE (receipt_id, effect_type)`, `UNIQUE (source_message_id, effect_type)`, `chk_inventory_ledger_signed_delta`. |
| Reconciliation Comparison | `reconciliation_results` (`reported_quantity`, `received_quantity`, `variance_quantity`, `status`, `processing_state`, `follow_up_status`) | `UNIQUE (receipt_id)`, `chk_reconciliation_variance_math`, `idx_reconciliation_unresolved_review`. |
## 3. Intentionally Unimplemented Next-Sprint Scope
1. **Transactional Receipt Workflow:** Wiring `POST /api/v1/warehouse-receipts` to execute inside a PostgreSQL transaction that persists `warehouse_receipts`, posts `inventory_ledger_entries`, and records `reconciliation_results`.
2. **Idempotent Submission Handling:** Persisting `Idempotency-Key` request fingerprints and returning stored HTTP responses for transport retries alongside database uniqueness protections.
3. **Stale-Snapshot Policy:** Application-level rules that detect late-arriving supplier snapshots, expire stale `PENDING_RECEIPT` records, or mark superseded snapshots (`SUPERSEDED`).
4. **Reconciliation Matching Engine:** Application logic that selects the governing open snapshot for an arriving dock receipt, pairs split deliveries, evaluates acceptable variance tolerances, and advances `follow_up_status`.
