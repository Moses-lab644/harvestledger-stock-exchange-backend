# V1 API Schema Map & Migration Plan
## 1. Migration Execution Plan (`0001` -> `0004`)
HarvestLedger applies forward-only SQL migrations in lexicographical order via the production CLI command `npm run db:migrate` (`tsx src/db/migrate.ts up`, backed by `src/db/migrator.ts`), recording SHA-256 checksums in `schema_migrations`:
| Order | Migration File | Schema & Data Responsibility |
| :--- | :--- | :--- |
| **1** | `db/migrations/0001_initial_schema.sql` | Creates `suppliers`, `products`, `supplier_products`, `stock_snapshots`, `warehouse_receipts`, `inventory_ledger_entries`, and `reconciliation_results` with baseline PKs, FKs, and composite uniqueness. |
| **2** | `db/migrations/0002_seed_synthetic_domain.sql` | Seeds deterministic reference suppliers, SKUs, authorized supplier-product memberships, and baseline synthetic snapshot/receipt fixtures (`ON CONFLICT DO NOTHING`). |
| **3** | `db/migrations/0003_inventory_effects_and_reconciliation.sql` | Evolves `inventory_ledger_entries` (signed `quantity_delta`, `effect_type`, `effect_status`, `source_message_id`, `UNIQUE (receipt_id, effect_type)`, `created_at`, `updated_at`) and `reconciliation_results` (`chk_reconciliation_variance_math`, `processing_state`, `failure_reason`, `created_at`, `updated_at`). |
| **4** | `db/migrations/0004_integrity_and_operational_indexes.sql` | Enforces global `UNIQUE (source_message_id)` on `warehouse_receipts`, `UNIQUE (source_message_id, effect_type)` on `inventory_ledger_entries`, `length(btrim(...)) > 0` nonblank identifier checks, chronological timestamp checks, and operational B-tree/partial indexes. |
## 2. Complete Version 1 API Contract (`src/contracts/v1/schemas.ts`) to PostgreSQL Persistence Map
### 2.1 Shared Headers & Runtime Contract Placeholder Metadata
| Contract Field / Header | Source Schema | Persistence Location | Status / Notes |
| :--- | :--- | :--- | :--- |
| `idempotency-key` (HTTP header) | `idempotencyHeadersSchema` | **Not persisted yet** | No `idempotency_records` table exists in `0001..0004`; deferred to next sprint. |
| `persisted` (`boolean`) | `stockSnapshotResponseSchema`, `warehouseReceiptResponseSchema` | **Runtime response flag only** | Currently returns `false` (`src/routes/v1/exchange.ts`); becomes `true` once DB writes are wired. |
| `persistenceMode` (`string`) | `stockSnapshotResponseSchema`, `warehouseReceiptResponseSchema` | **Runtime response flag only** | Currently `'CONTRACT_PLACEHOLDER'`; replaced by persisted mode in next sprint. |
### 2.2 `POST /api/v1/stock-snapshots` (`createStockSnapshotBodySchema` & `stockSnapshotResponseSchema`)
| V1 Contract Field | Owning Table & Column | Type & PostgreSQL Enforcement |
| :--- | :--- | :--- |
| `snapshotId` (response) | `stock_snapshots.snapshot_id` | `VARCHAR(64) PRIMARY KEY`, `chk_snapshots_nonblank_ids`. |
| `sourceMessageId` (body/response) | `stock_snapshots.source_message_id` | `VARCHAR(128) NOT NULL`, `chk_snapshots_nonblank_ids`, `UNIQUE (supplier_id, source_message_id)` (`23505`), `idx_snapshots_source_message_id`. |
| `sourceVersion` (body/response) | `stock_snapshots.source_version` | `VARCHAR(64) NOT NULL`, `chk_snapshots_nonblank_ids` (`23514`). |
| `supplierId` (body/response) | `stock_snapshots.supplier_id` | `VARCHAR(64) NOT NULL REFERENCES suppliers(supplier_id)` & composite FK `(supplier_id, sku)` (`23503`). |
| `warehouseId` (body/response) | `stock_snapshots.warehouse_id` | `VARCHAR(64) NOT NULL`, `chk_snapshots_nonblank_ids` (`23514`). |
| `sku` (body/response) | `stock_snapshots.sku` | `VARCHAR(64) NOT NULL REFERENCES products(sku)` & composite FK `(supplier_id, sku)` (`23503`). |
| `unit` (body/response) | `stock_snapshots.unit` | `VARCHAR(32) NOT NULL`, `chk_snapshots_nonblank_ids` (`23514`). |
| `reportedQuantity` (body/response) | `stock_snapshots.reported_quantity` | `INTEGER NOT NULL CHECK (reported_quantity >= 0)` (`23514`). |
| `submittedAt` (body/response) | `stock_snapshots.submitted_at` | `TIMESTAMPTZ NOT NULL`, indexed via `idx_snapshots_supplier_submitted_at`. |
| `status` (response) | `stock_snapshots.status` | `VARCHAR(32) NOT NULL DEFAULT 'PENDING_RECEIPT' CHECK (status IN ('PENDING_RECEIPT', 'RECONCILED', 'SUPERSEDED'))` (`23514`). |
| `createdAt` (response) | `stock_snapshots.created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `chk_snapshots_created_after_submitted` (`created_at >= submitted_at`). |
### 2.3 `POST /api/v1/warehouse-receipts` (`createWarehouseReceiptBodySchema` & `warehouseReceiptResponseSchema`)
| V1 Contract Field / Nested Object | Owning Table & Column | Type & PostgreSQL Enforcement |
| :--- | :--- | :--- |
| `receiptId` (response) | `warehouse_receipts.receipt_id` | `VARCHAR(64) PRIMARY KEY`, `chk_receipts_nonblank_ids`. |
| `sourceMessageId` (body/response) | `warehouse_receipts.source_message_id` | `VARCHAR(128) NOT NULL`, `chk_receipts_nonblank_ids`, global `uq_receipts_source_message_id` (`23505`). |
| `supplierId` (body/response) | `warehouse_receipts.supplier_id` | `VARCHAR(64) NOT NULL`, composite FK `(supplier_id, sku) REFERENCES supplier_products(supplier_id, sku)` (`23503`). |
| `externalReceiptRef` (body/response) | `warehouse_receipts.external_receipt_ref` | `VARCHAR(128) NOT NULL`, `chk_receipts_nonblank_ids`, `UNIQUE (supplier_id, external_receipt_ref)` (`23505`). |
| `warehouseId` (body/response) | `warehouse_receipts.warehouse_id` | `VARCHAR(64) NOT NULL`, `chk_receipts_nonblank_ids` (`23514`). |
| `snapshotId` (body/response) | `warehouse_receipts.snapshot_id` | `VARCHAR(64) NOT NULL REFERENCES stock_snapshots(snapshot_id)` (`23503`), `idx_receipts_snapshot_id`. |
| `sku` (body/response) | `warehouse_receipts.sku` | `VARCHAR(64) NOT NULL`, composite FK `(supplier_id, sku) REFERENCES supplier_products(supplier_id, sku)` (`23503`). |
| `unit` (body/response) | `warehouse_receipts.unit` | `VARCHAR(32) NOT NULL`, `chk_receipts_nonblank_ids` (`23514`). |
| `receivedQuantity` (body/response) | `warehouse_receipts.received_quantity` | `INTEGER NOT NULL CHECK (received_quantity >= 1)` (`23514`). |
| `receivedAt` (body/response) | `warehouse_receipts.received_at` | `TIMESTAMPTZ NOT NULL`, indexed via `idx_receipts_supplier_received_at` & `idx_receipts_warehouse_received_at`. |
| `createdAt` (response) | `warehouse_receipts.created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `chk_receipts_created_after_received` (`created_at >= received_at`). |
| `reconciliation.reconciliationId` | `reconciliation_results.reconciliation_id` | `VARCHAR(64) PRIMARY KEY`, `chk_reconciliation_nonblank_ids`. |
| `reconciliation.reportedQuantity` | `reconciliation_results.reported_quantity` | `INTEGER NOT NULL CHECK (reported_quantity >= 0)` (`23514`). |
| `reconciliation.receivedQuantity` | `reconciliation_results.received_quantity` | `INTEGER NOT NULL CHECK (received_quantity >= 1)` (`23514`). |
| `reconciliation.varianceQuantity` | `reconciliation_results.variance_quantity` | `INTEGER NOT NULL`, `chk_reconciliation_variance_math` (`variance_quantity = received_quantity - reported_quantity`). |
| `reconciliation.status` | `reconciliation_results.status` | `VARCHAR(32) NOT NULL CHECK (status IN ('MATCHED', 'DISCREPANCY_SHORTAGE', 'DISCREPANCY_OVERAGE'))`. |
| Downstream stock movement | `inventory_ledger_entries` | `quantity_delta <> 0` (`RECEIPT_INTAKE > 0`, `ADJUSTMENT_REVERSAL < 0`), `effect_status IN ('PENDING_POSTING', 'POSTED', 'REVERSED')`, `UNIQUE (receipt_id, effect_type)`. |
| Downstream processing & follow-up | `reconciliation_results` | `processing_state IN ('PENDING_RECONCILIATION', 'COMPLETED', 'FAILED')`, `follow_up_status IN ('NOT_REQUIRED', 'OPEN', 'IN_REVIEW', 'RESOLVED')`, `failure_reason`. |
## 3. Intentionally Unimplemented Next-Sprint Scope
1. **Transactional Receipt Workflow:** Wiring `POST /api/v1/warehouse-receipts` (and `POST /api/v1/stock-snapshots`) to execute inside a PostgreSQL transaction that persists `warehouse_receipts`, posts `inventory_ledger_entries`, and records `reconciliation_results`.
2. **Idempotent Submission Handling:** Persisting `idempotency-key` header request fingerprints and returning stored HTTP responses for transport retries alongside database uniqueness protections.
3. **Stale-Snapshot Policy:** Application-level rules that detect late-arriving supplier snapshots, expire stale `PENDING_RECEIPT` records, or mark superseded snapshots (`SUPERSEDED`).
4. **Reconciliation Matching Engine:** Application logic that selects the governing open snapshot for an arriving dock receipt, pairs split deliveries, evaluates acceptable variance tolerances, and advances `follow_up_status`.
## 4. Recorded PostgreSQL 16 Integration Verification (`harvestledger_test`)
    $ DATABASE_URL="postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_test" TEST_DB_RESET=true npm test
    ✓ tests/end-to-end-schema-plan.test.ts (2 tests)
      ✓ executes the production db:migrate command from an empty schema, verifies idempotent re-run, and verifies every link in the trace
      ✓ rejects broken references, invalid quantities/math, duplicate identities, and invalid processing states
    ✓ tests/operational-query-tuning.test.ts (3 tests)
    ✓ tests/inventory-effects-reconciliation.test.ts (4 tests)
    ✓ tests/domain-migration-seed.test.ts (4 tests)
    Test Files  14 passed (14)
         Tests  61 passed (61)
| Downstream processing & follow-up | `reconciliation_results` | `processing_state IN ('PENDING_RECONCILIATION', 'COMPLETED', 'FAILED')`, `follow_up_status IN ('NOT_REQUIRED', 'OPEN', 'IN_REVIEW', 'RESOLVED')`, `failure_reason`. |
## 3. Intentionally Unimplemented Next-Sprint Scope
1. **Transactional Receipt Workflow:** Wiring `POST /api/v1/warehouse-receipts` (and `POST /api/v1/stock-snapshots`) to execute inside a PostgreSQL transaction that persists `warehouse_receipts`, posts `inventory_ledger_entries`, and records `reconciliation_results`.
2. **Idempotent Submission Handling:** Persisting `idempotency-key` header request fingerprints and returning stored HTTP responses for transport retries alongside database uniqueness protections.
3. **Stale-Snapshot Policy:** Application-level rules that detect late-arriving supplier snapshots, expire stale `PENDING_RECEIPT` records, or mark superseded snapshots (`SUPERSEDED`).
4. **Reconciliation Matching Engine:** Application logic that selects the governing open snapshot for an arriving dock receipt, pairs split deliveries, evaluates acceptable variance tolerances, and advances `follow_up_status`.
## 4. Recorded PostgreSQL 16 Integration Verification (`harvestledger_test`)
    $ DATABASE_URL="postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_test" TEST_DB_RESET=true npm test
    ✓ tests/end-to-end-schema-plan.test.ts (2 tests)
      ✓ executes the production db:migrate command from an empty schema, verifies idempotent re-run, and verifies every link in the trace
      ✓ rejects broken references, invalid quantities/math, duplicate identities, and invalid processing states
    ✓ tests/operational-query-tuning.test.ts (3 tests)
    ✓ tests/inventory-effects-reconciliation.test.ts (4 tests)
    ✓ tests/domain-migration-seed.test.ts (4 tests)
    Test Files  14 passed (14)
         Tests  61 passed (61)
