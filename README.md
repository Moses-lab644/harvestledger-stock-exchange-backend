# HarvestLedger Supplier Stock Exchange
Backend service baseline for the HarvestLedger Supplier Stock Exchange, built with TypeScript, Node.js, Fastify, PostgreSQL (`pg`), and Vitest.
## Requirements
- Node.js 20.12 or later (needed to load `.env`; see `engines` in `package.json`)
- npm
- PostgreSQL (optional for this baseline; reserved for upcoming database tasks)
Full setup guide, including the PostgreSQL steps and test modes: [docs/local-setup.md](docs/local-setup.md).

## Installation
    npm install
## Local Configuration & Environment Variables
Copy `.env.example` to `.env` as a starting template (never commit `.env` or real secrets):
    cp .env.example .env
On Node.js `>= 20.12`, `loadEnvFileIfPresent()` (`src/env-file.ts`) automatically loads `.env` if present, or you can export variables directly in your shell before running `npm run dev`:
    PORT=3000 HOST=0.0.0.0 DATABASE_URL=postgresql://<local-user>:<local-password>@localhost:5432/harvestledger_dev npm run dev
### Variable Reference
- `PORT` *(Active)*: TCP port the Fastify HTTP server binds to. Defaults to `3000` when unset.
- `HOST` *(Active)*: Network interface address the server listens on. Defaults to `0.0.0.0` when unset.
- `DATABASE_URL` *(Active validation)*: Required PostgreSQL connection string validated at startup by `loadDatabaseConfig()` (`src/config/database.ts`) before listening (no database connection is opened on startup). `.env.example` leaves `DATABASE_URL=` blank so no connection string or credentials are committed; supply real credentials only in your local `.env` or shell environment.
## Development Startup
    npm run dev
Starts the Fastify server in watch mode via `tsx watch src/server.ts` on port 3000 by default (`http://localhost:3000`). It needs `DATABASE_URL` set; see the guide above.
## Health Check
Verify the running process with:
    GET http://localhost:3000/health
Expected response (`HTTP 200 OK`):
    {
      "status": "ok",
      "service": "harvestledger-exchange-api"
    }
## Production Build
    npm run build
    npm start
## Tests & Coverage
    npm test
    npm run coverage
## Verification Log
### 1. Initial Maintenance Commit Order (`git log --reverse --stat`)
    746f5b1 chore: add root gitignore
     .gitignore | 12 ++++++++++++
     1 file changed, 12 insertions(+)
    7ae0ab7 feat: create runnable TypeScript Fastify service baseline
     README.md            | 45 +++++++++++++++++++++++++++++++++++++++++++++
     package.json         | 28 ++++++++++++++++++++++++++++
     src/app.ts           | 11 +++++++++++
     src/server.ts        | 15 +++++++++++++++
     tests/health.test.ts | 19 +++++++++++++++++++
     tsconfig.json        | 16 ++++++++++++++++
     vitest.config.ts     | 12 ++++++++++++
    dea8ce3 chore: correct package metadata
     package.json | 18 +++++++++---------
### 2. Recorded Development Startup & Health Response
    $ npm run dev
    > harvestledger-stock-exchange-backend@1.0.0 dev
    > tsx watch src/server.ts
    {"level":30,"msg":"Server listening at http://127.0.0.1:3000"}
    $ curl -i http://localhost:3000/health
    HTTP/1.1 200 OK
    {"status":"ok","service":"harvestledger-exchange-api"}
## Architecture
- [Service Ownership and Bounded Context](docs/architecture/service-ownership-and-boundaries.md): Defines bounded service scope, external integrations, end-to-end data flow, and the Green Valley Produce / Northside Distribution Centre 240-crate vs. 210-crate tomato reconciliation scenario.

- [API v1 Integration Contract](docs/api/v1-integration-contract.md): Specifies /api/v1 endpoints for supplier stock snapshots and warehouse receipts, required sourceMessageId and Idempotency-Key headers, and transport retry vs. duplicate message deduplication rules.

- [Traceable Reconciliation Data Model](docs/architecture/reconciliation-data-model.md): Defines relational entities (supplier_stock_snapshots, warehouse_receipts, reconciliation_results, idempotency_records), sender/timestamp traceability fields, and integrity constraints.

- [Duplicate-Receipt Protection Design](docs/architecture/duplicate-receipt-protection.md): Defends database-backed uniqueness and idempotency over application-only checks with repeatable concurrency verification.

- [Supplier-Product Membership Specification](docs/architecture/supplier-product-membership.md): Defines composite uniqueness, foreign keys, SQL migration sketch, and validation rules distinguishing missing IDs from unauthorized supplier-product pairings.

- [Stock-Exchange Relational Model & Schema Decision](docs/architecture/stock-exchange-relational-model.md): Defines the conceptual ER model, authoritative inventory ledger effects, relational keys/constraints, SQL DDL examples, and end-to-end shipment trace.

- [PostgreSQL Migration Workflow](docs/database/migrations.md): Documents `npm run db:migrate`, `npm run db:status`, schema_migrations tracking, and the append-only migration ordering rule.

- [Inventory Effects & Reconciliation Representation](docs/architecture/inventory-effects-and-reconciliation.md): Documents separate inventory ledger effects, reconciliation outcomes, and explicit processing-state evidence.

- [Integrity Constraints & Operational Query Tuning](docs/database/integrity-and-query-tuning.md): Documents uniqueness/timestamp invariants, targeted operational indexes, fault diagnosis with query plans, and database vs. application duplicate policy.

- [V1 API Schema Map & Migration Plan](docs/database/schema-map-and-migration-plan.md): Connects v1 API contract fields to PostgreSQL persistence tables/constraints and defines the intentionally unimplemented next-sprint workflows.


### 3. Current Baseline Startup & `/health` Verification (`sprint/month-03-1-0e355525`)
    $ npm run build && npm test
    Test Files  15 passed (15)
         Tests  57 passed | 7 skipped (64)
    $ PORT=3000 HOST=127.0.0.1 DATABASE_URL=postgresql://<local-user>:<local-password>@localhost:5432/harvestledger_dev npm run dev
    {"level":30,"environment":"development","port":3000,"databaseConfig":"valid","msg":"Startup configuration validated"}
    {"level":30,"msg":"Server listening at http://127.0.0.1:3000"}
    $ curl -i http://localhost:3000/health
    HTTP/1.1 200 OK
    {"status":"ok","service":"harvestledger-exchange-api"}


- [Fastify Application Composition Structure](docs/architecture/fastify-composition-structure.md): Documents the composition root, startup entry point, module dependency flow, and service/repository ownership for future snapshot and receipt workflows.

- [Versioned Health & Discovery API Contract](docs/api/v1-health-and-readiness.md): Defines /api/v1/health and /api/v1 schemas, x-request-id correlation, structured request logging, and liveness vs. honest HTTP-only readiness semantics.

- [Centralized Safe HTTP Error Handling](docs/architecture/centralized-error-handling.md): Defines the AppError hierarchy, global Fastify error/not-found handling, secret redaction, x-request-id correlation, and the client stability vs. operator diagnostics trade-off.
### 4. Durable PostgreSQL Snapshot Persistence & Fail-Safe Verification (`sprint/month-04-1-0e355525`)
Verified against an isolated migrated PostgreSQL schema (`0001_initial_schema` through `0007_warehouses_and_traceable_references`) and unconfigured startup mode:
- **Migration Rules Verified (`db/migrations/0001_initial_schema.sql`, `0002_seed_synthetic_domain.sql`):**
  - `stock_snapshots`: `snapshot_id VARCHAR(64) PRIMARY KEY`, `source_message_id VARCHAR(128) NOT NULL`, `uq_snapshots_source_msg UNIQUE (supplier_id, source_message_id)`, `fk_snapshots_membership FOREIGN KEY (supplier_id, sku) REFERENCES supplier_products (supplier_id, sku)`.
  - `idempotency_records`: `idempotency_key VARCHAR(128) PRIMARY KEY`, `endpoint`, `request_fingerprint CHAR(64) NOT NULL`, `response_status`, `response_body JSONB`, `resource_id`.
- **Verified Behaviors:**
  - Unconfigured persistence fails safely with `503 DEPENDENCY_UNAVAILABLE` rather than returning a non-persisted placeholder acceptance.
  - Valid `POST /api/v1/stock-snapshots` inserts into `stock_snapshots` and `idempotency_records`, returning `201 Created` (`persisted: true`, `persistenceMode: "POSTGRES"`) with matching `sourceMessageId` confirmed via independent SQL query.
  - Cross-instance / post-restart replay returns `200 OK` with original `snapshotId` and `sourceMessageId`; conflicting payload reuse returns `409 IDEMPOTENCY_KEY_REUSED`; unlinked `(supplier_id, sku)` (`sup_riv_003` + `sku_tomato_roma_crate`) rolls back and returns `422 UNPROCESSABLE_ENTITY`; missing `Idempotency-Key` returns `400 VALIDATION_ERROR`, leaving snapshot row count unchanged.
```text
\$ npx vitest run tests/snapshot-durable-persistence.test.ts
 ✓ tests/snapshot-durable-persistence.test.ts (2 tests) 1441ms
   ✓ Durable stock snapshot persistence and cross-process idempotency against migrated PostgreSQL (2)
     ✓ refuses to accept stock snapshots when durable PostgreSQL persistence is not configured (503 DEPENDENCY_UNAVAILABLE) 413ms
     ✓ stores accepted snapshot with sourceMessageId, enforces cross-restart idempotency, and rejects inconsistent supplier-product identity in PostgreSQL 1023ms
 Test Files  1 passed (1)
      Tests  3 passed (3)
```
### 4. Durable PostgreSQL Snapshot Persistence & Fail-Safe Verification (`sprint/month-04-1-0e355525`)
Verified against an isolated migrated PostgreSQL schema (`0001_initial_schema` through `0008_snapshot_audit_and_constraints`) and unconfigured startup mode:
- **Complete `stock_snapshots` & `idempotency_records` Migration Definitions (`0001`, `0004`, `0007`, `0008`):**
  - `stock_snapshots`: `snapshot_id VARCHAR(64) PRIMARY KEY`, `supplier_id VARCHAR(64) NOT NULL`, `sku VARCHAR(64) NOT NULL`, `source_message_id VARCHAR(128) NOT NULL`, `source_version VARCHAR(64) NOT NULL`, `warehouse_id VARCHAR(64) NOT NULL`, `unit VARCHAR(32) NOT NULL`, `reported_quantity INTEGER NOT NULL CHECK (reported_quantity >= 0)`, `submitted_at TIMESTAMPTZ NOT NULL`, `status VARCHAR(24) NOT NULL CHECK (status IN ('PENDING_RECEIPT', 'RECONCILED'))`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW() CHECK (created_at >= submitted_at)`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW() CHECK (updated_at >= created_at)`.
  - Referential & Uniqueness Constraints: `fk_snapshots_membership FOREIGN KEY (supplier_id, sku) REFERENCES supplier_products (supplier_id, sku)` (where `supplier_products` references `suppliers(supplier_id)` and `products(sku)` with `ON DELETE RESTRICT`), `fk_stock_snapshots_warehouse FOREIGN KEY (warehouse_id) REFERENCES warehouses (warehouse_id)`, `uq_snapshots_source_msg UNIQUE (supplier_id, source_message_id)`, and `idempotency_records` (`idempotency_key VARCHAR(128) PRIMARY KEY`, `endpoint`, `request_fingerprint CHAR(64) NOT NULL`, `response_status`, `response_body JSONB`, `resource_id`).
- **Live PostgreSQL Integration & Direct-DB Verification Results:**
  - Confirmed `information_schema.columns` exposes all 12 required columns including `created_at` and `updated_at`.
  - Confirmed `POST /api/v1/stock-snapshots` (`201 Created`) persists `sourceMessageId` and returns it on subsequent `GET /api/v1/stock-snapshots/:snapshotId` (`200 OK`, with `404 SNAPSHOT_NOT_FOUND` for unknown IDs).
  - Confirmed retry (`200 OK`), conflicting `Idempotency-Key` reuse (`409 IDEMPOTENCY_KEY_REUSED`), same-supplier duplicate `sourceMessageId` (`409 CONFLICT`), distinct-supplier same `sourceMessageId` (`201 Created`), and direct SQL rejections for missing supplier (`23503`), missing product (`23503`), and negative `reported_quantity` (`23514`).
```text
\$ npx vitest run tests/snapshot-durable-persistence.test.ts
 ✓ tests/snapshot-durable-persistence.test.ts (2 tests) 1653ms
   ✓ Durable stock snapshot persistence and cross-process idempotency against migrated PostgreSQL (2)
     ✓ refuses to accept stock snapshots when durable PostgreSQL persistence is not configured (503 DEPENDENCY_UNAVAILABLE) 624ms
     ✓ stores accepted snapshot with sourceMessageId, enforces cross-restart idempotency, and rejects inconsistent supplier-product identity in PostgreSQL 1026ms
 Test Files  1 passed (1)
      Tests  3 passed (3)
\$ npm test
 Test Files  22 passed | 3 skipped (25)
      Tests  119 passed | 11 skipped (130)
```
### 5. Snapshot Ingestion Workflow, Concurrent Retries & Failure Diagnostics Verification (`sprint/month-04-1-0e355525`)
Verified end-to-end across HTTP boundary, `ExchangeApplicationService`, `PostgresExchangePersistence`, and centralized error diagnostics:
- Accepted new synthetic snapshot returns `201 Created` (`status: "PENDING_RECEIPT"`, `persisted: true`, `persistenceMode: "POSTGRES"`) and writes 1 row to `stock_snapshots`.
- Sequential and concurrent overlapping retries on the same `Idempotency-Key` return `200 OK` with the original `snapshotId` and add zero extra rows; conflicting payload reuse returns `409 IDEMPOTENCY_KEY_REUSED`; duplicate `sourceMessageId` on a new key returns `409 CONFLICT`.
- Unknown `supplierId` and unknown `sku` each return `422 UNPROCESSABLE_ENTITY` without adding a row.
- Unexpected PostgreSQL failure returns generic `500 INTERNAL_SERVER_ERROR` (`"Internal Server Error"`) while structured logs capture `requestId`, `operation: "PostgresExchangePersistence.persistSnapshot"`, `pgCode`, and `pgCode` without logging untrusted client-supplied body fields.
```text
\$ npx vitest run tests/snapshot-ingestion-outcomes.test.ts
 ✓ tests/snapshot-ingestion-outcomes.test.ts (2 tests)
   ✓ Stock snapshot ingestion workflow state table & failure diagnostics (/api/v1/stock-snapshots) (2)
     ✓ verifies end-to-end acceptance, sequential and overlapping retries, conflicting reuse, and unknown supplier/product rejections in PostgreSQL
     ✓ returns a generic 500 response on unexpected database failures while recording operation name and non-sensitive diagnostics
 Test Files  1 passed (1)
      Tests  3 passed (3)
```
### 5. Snapshot Ingestion Workflow, Concurrent Retries & Failure Diagnostics Verification (`sprint/month-04-1-0e355525`)
Verified end-to-end across HTTP boundary, `ExchangeApplicationService`, `PostgresExchangePersistence`, and centralized error diagnostics:
- Accepted new synthetic snapshot returns `201 Created` (`status: "PENDING_RECEIPT"`, `persisted: true`, `persistenceMode: "POSTGRES"`) and writes 1 row to `stock_snapshots`.
- Sequential and concurrent overlapping retries on the same `Idempotency-Key` return `200 OK` with the original `snapshotId` and add zero extra rows; conflicting payload reuse returns `409 IDEMPOTENCY_KEY_REUSED`; duplicate `sourceMessageId` on a new key returns `409 CONFLICT`.
- Unknown `supplierId` and unknown `sku` each return `422 UNPROCESSABLE_ENTITY` without adding a row.
- Unexpected PostgreSQL failure returns generic `500 INTERNAL_SERVER_ERROR` (`"Internal Server Error"`) while structured logs capture `requestId`, `operation: "PostgresExchangePersistence.persistSnapshot"`, `pgCode`, and `pgCode` without logging untrusted client-supplied body fields.
```text
\$ npx vitest run tests/snapshot-ingestion-outcomes.test.ts
 ✓ tests/snapshot-ingestion-outcomes.test.ts (2 tests)
   ✓ Stock snapshot ingestion workflow state table & failure diagnostics (/api/v1/stock-snapshots) (2)
     ✓ verifies end-to-end acceptance, sequential and overlapping retries, conflicting reuse, and unknown supplier/product rejections in PostgreSQL
     ✓ returns a generic 500 response on unexpected database failures while recording operation name and non-sensitive diagnostics
 Test Files  1 passed (1)
      Tests  3 passed (3)
```
### 6. v1 Snapshot Retry Safety, Timeout Fault Diagnosis & Contract Verification (`sprint/month-04-1-0e355525`)
Reproducible synthetic API example (`sup_gvp_001`, `wh_ndc_014`, `sku_tomato_roma_crate` — zero real supplier/warehouse data):
```bash
curl -i -X POST http://localhost:3000/api/v1/stock-snapshots \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: idem_gvp_20261214_501" \
  -d '{"sourceMessageId":"msg_gvp_20261214_501","sourceVersion":"v1","supplierId":"sup_gvp_001","warehouseId":"wh_ndc_014","sku":"sku_tomato_roma_crate","unit":"crates","reportedQuantity":240,"submittedAt":"2026-12-14T09:00:00Z"}'
```
- **Timeout-After-Commit Fault:** Replaying the identical request after a client timeout returns `200 OK` with the original `snapshotId` and creates zero duplicate rows in `stock_snapshots`.
- **Correction Trade-Off & `/api/v2` Decision:** Reusing the same `Idempotency-Key` with a modified `reportedQuantity` (`225`) returns `409 IDEMPOTENCY_KEY_REUSED`, and reusing `sourceMessageId` under a new key returns `409 CONFLICT` so accepted history is never silently overwritten. In `/api/v1`, corrections must use a new `sourceMessageId` + `Idempotency-Key` (append-only audit trail); `/api/v2` will add an explicit `supersedesSnapshotId` link.
```text
\$ npx vitest run tests/v1-snapshot-retry-contract.test.ts
 ✓ tests/v1-snapshot-retry-contract.test.ts (3 tests)
   ✓ v1 Stock Snapshot Retry Safety, Timeout Recovery & Contract Verification (3)
     ✓ enforces snapshot acceptance and duplicate decision rules in isolation without HTTP or PostgreSQL
     ✓ diagnoses timeout-after-commit retry safety, enforces contract boundaries, and preserves immutable history on supplier corrections in PostgreSQL
     ✓ fails safely on unconfigured storage (503) and unexpected DB failure (500) without leaking internals
 Test Files  1 passed (1)
      Tests  3 passed (3)
```
### 6. v1 Snapshot Retry Safety, Timeout Fault Diagnosis & Contract Verification (`sprint/month-04-1-0e355525`)
Reproducible synthetic API example (`sup_gvp_001`, `wh_ndc_014`, `sku_tomato_roma_crate` — zero real supplier/warehouse data):
```bash
curl -i -X POST http://localhost:3000/api/v1/stock-snapshots \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: idem_gvp_20261214_501" \
  -d '{"sourceMessageId":"msg_gvp_20261214_501","sourceVersion":"v1","supplierId":"sup_gvp_001","warehouseId":"wh_ndc_014","sku":"sku_tomato_roma_crate","unit":"crates","reportedQuantity":240,"submittedAt":"2026-12-14T09:00:00Z"}'
```
- **Timeout-After-Commit Fault:** Replaying the identical request after a client timeout returns `200 OK` with the original `snapshotId` and creates zero duplicate rows in `stock_snapshots`.
- **Correction Trade-Off & `/api/v2` Decision:** Reusing the same `Idempotency-Key` with a modified `reportedQuantity` (`225`) returns `409 IDEMPOTENCY_KEY_REUSED`, and reusing `sourceMessageId` under a new key returns `409 CONFLICT` so accepted history is never silently overwritten. In `/api/v1`, corrections must use a new `sourceMessageId` + `Idempotency-Key` (append-only audit trail); `/api/v2` will add an explicit `supersedesSnapshotId` link.
```text
\$ npx vitest run tests/v1-snapshot-retry-contract.test.ts
 ✓ tests/v1-snapshot-retry-contract.test.ts (3 tests)
   ✓ v1 Stock Snapshot Retry Safety, Timeout Recovery & Contract Verification (3)
     ✓ enforces snapshot acceptance and duplicate decision rules in isolation without HTTP or PostgreSQL
     ✓ diagnoses timeout-after-commit retry safety, enforces contract boundaries, and preserves immutable history on supplier corrections in PostgreSQL
     ✓ fails safely on unconfigured storage (503) and unexpected DB failure (500) without leaking internals
 Test Files  1 passed (1)
      Tests  3 passed (3)
```
