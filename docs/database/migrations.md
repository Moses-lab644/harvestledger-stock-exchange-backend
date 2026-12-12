# PostgreSQL Migration Workflow, Recovery & Ordering Rules
## 1. Local Configuration & Process Environment
Database migration commands (`npm run db:migrate`, `npm run db:status`, and `npm run db:reset`) load configuration through `runMigrationCli()` (`src/db/migrate.ts`) and `loadPostgresConnectionConfig()` (`src/config/database.ts`).
- **Automatic `.env` Loading with Explicit Shell Precedence:** When invoked via the CLI (`process.env`), `runMigrationCli()` calls `loadEnvFileIfPresent()` (`src/env-file.ts`), which loads unset variables from `.env` if present on disk while preserving any explicitly supplied shell/process environment variables (`DATABASE_URL`, `PGSSLMODE`, etc.) without overwriting them.
- **Tracked placeholder template (`.env.example`):**
  ```env
  DATABASE_URL=postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_dev
  ```
  Never commit real credentials or `.env` to Git. See `docs/local-setup.md` for creating the local `harvest_dev` role and dedicated `harvestledger_dev` database.
- **Supplying `DATABASE_URL` in your shell (Bash / macOS / Linux):**
  ```bash
  DATABASE_URL="postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_dev" npm run db:migrate
  ```
- **Supplying `DATABASE_URL` in PowerShell (Windows):**
  ```powershell
  \$env:DATABASE_URL = "postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_dev"
  npm run db:migrate
  ```
---
## 2. Standard Migration Commands
- **Apply pending migrations in order:**
  ```bash
  npm run db:migrate
  ```
  Ensures `schema_migrations` exists, runs each unapplied `db/migrations/NNNN_*.sql` file inside its own database transaction (`BEGIN` ... `COMMIT`), and records its `version` and SHA-256 `checksum`. Re-running `npm run db:migrate` is idempotent and skips already-applied versions.
- **Verify current schema migration state:**
  ```bash
  npm run db:status
  ```
  Prints the sanitized database target (`user@host:port/database`, never the password), the list of applied migrations with timestamps, and any pending migrations.
---
## 3. Dedicated Local Database Reset (Destructive -- Local Dev/Test Only)
> **WARNING -- PERMANENT DATA LOSS:** Resetting drops the entire `public` schema (`DROP SCHEMA public CASCADE`) and destroys **all tables and data** in the target database before re-applying migrations from `0001_initial_schema.sql`. Never run a reset against shared, staging, or production databases.
To prevent accidental data loss in other databases, `npm run db:reset` enforces **two mandatory safety guards**:
1. Requires explicit confirmation via `--confirm-local-reset` (or `CONFIRM_LOCAL_RESET=true`).
2. Refuses to execute unless `DATABASE_URL` points to `localhost` (`127.0.0.1` / `::1`) **and** targets only a dedicated disposable local database (`harvestledger_dev` or `harvestledger_test`). All other databases remain untouched.
### Reset Sequence for a Disposable Local Database
```bash
# 1. Confirm DATABASE_URL points only to your disposable local database
export DATABASE_URL="postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_dev"
# 2. Drop and recreate the local public schema, then re-apply all migrations
npm run db:reset -- --confirm-local-reset
# 3. Verify clean migration state (0 pending, all migrations applied)
npm run db:status
```
---
## 4. Migration Ordering, Rollback & Immutability Rules
1. **Sequential Naming & Ordering (`NNNN_description.sql`):**
   Every migration in `db/migrations/` uses a unique, zero-padded 4-digit prefix (`0001_initial_schema.sql`, `0002_...sql`). Migrations run strictly in ascending lexicographical order so every developer and deployment environment converges on the exact same schema.
2. **Automatic Transaction Rollback on Failure:**
   Each migration runs inside an explicit `BEGIN` / `COMMIT` transaction. If any SQL statement fails partway through a migration, the runner executes `ROLLBACK` so partial DDL changes are not left behind and the failed migration is not recorded in `schema_migrations`.
3. **Recovery Expectations -- Never Edit Shared or Applied Migrations:**
   - **Local-only mistake (not yet shared):** If a new migration fails or needs adjustment on your own disposable local database before sharing, fix the unapplied SQL file (or reset your disposable local `harvestledger_dev` database with `npm run db:reset -- --confirm-local-reset`) and re-run `npm run db:migrate`.
   - **Shared or already-applied migration:** Once a migration has been committed/shared or applied outside a disposable local database, **never edit or delete that `.sql` file**. Create a new higher-numbered forward migration (e.g., `0002_add_index.sql`) to evolve or correct the schema. The runner verifies a SHA-256 checksum on every applied migration and aborts if an already-applied file was altered.
---
## 5. Verified PostgreSQL 16 Integration & Seed Constraint Output
Executed against dedicated disposable test database `harvestledger_test` on PostgreSQL 16 (`localhost:5432`):
    $ DATABASE_URL="postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_test" TEST_DB_RESET=true npm test -- tests/domain-migration-seed.test.ts
    - tests/domain-migration-seed.test.ts (4 tests) 361ms
      - orders 0001_initial_schema and 0002_seed_synthetic_domain sequentially
      - protects development databases from automated test resets without TEST_DB_RESET=true and harvestledger_test
      - verifies exact foreign-key constraint names and re-throws unrelated database errors
      - PostgreSQL Disposable Test Database Integration Proof (harvestledger_test)
        - applies 0001 + 0002 on harvestledger_test and enforces all FK and unique constraints
    $ DATABASE_URL="postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_test" npm run db:verify-seed
    {"target":"harvest_dev@localhost:5432/harvestledger_test","verified":true,"suppliersCount":3,"productsCount":2,"membershipsCount":3,"snapshotsCount":1,"receiptsCount":1,"linkedTomatoSuppliers":["sup_gvp_001","sup_sun_002"],"unlinkedCheckPassed":true,"missingSnapshotFkRejected":true}
### Task 3 PostgreSQL 16 Integration Verification (`0003_inventory_effects_and_reconciliation.sql`)
    $ DATABASE_URL="postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_test" TEST_DB_RESET=true npm test
    - tests/domain-migration-seed.test.ts (4 tests) 349ms
    - tests/inventory-effects-reconciliation.test.ts (4 tests) 546ms
      - computes MATCHED, DISCREPANCY_SHORTAGE, and DISCREPANCY_OVERAGE outcomes and signed effects deterministically
      - distinguishes receipt acceptance, inventory effect posting, and reconciliation completion states
      - enforces variance math, signed effects, (receipt_id, effect_type) uniqueness, audit timestamps, and indirect joins
      - backfills truthful source_message_id per receipt when upgrading pre-0003 ledger rows
    Test Files  12 passed (12)
         Tests  56 passed (56)
---
## 6. Fresh Local Database Setup, Forward-Only Audit-Trail Decision & Sprint 2 Verification
### Creating a Fresh Local Database
1. Create the local role and database in `psql` as a PostgreSQL superuser:
   ```sql
   CREATE USER harvest_dev WITH PASSWORD 'change-me-local-only';
   CREATE DATABASE harvestledger_dev OWNER harvest_dev;
   ```
2. Copy `.env.example` to `.env` locally (never commit `.env`) and set `DATABASE_URL`:
   ```env
   PORT=3000
   HOST=0.0.0.0
   DATABASE_URL=postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_dev
   PGSSLMODE=disable
   ```
3. Apply all pending migrations and verify state:
   ```bash
   npm run db:status
   npm run db:migrate
   npm run db:status
   ```
### Why Forward-Only Migrations Are Used Instead of Editing Applied Migrations
- **Deterministic Environment Convergence:** Every developer laptop, CI runner, and staging/production database replays the exact same sequence of numbered `.sql` files (`0001_initial_schema.sql`, `0002_...`, etc.). If an already-applied file were edited in place, environments that had already executed `0001` would silently diverge from fresh environments.
- **Cryptographic Tamper Detection (`schema_migrations`):** The runner records a SHA-256 checksum of every applied SQL file in `schema_migrations` and immediately aborts if an applied migration file is modified on disk.
- **Preserving an Operational Audit Trail:** When a schema constraint or index must be refined after deployment, authoring a new forward migration (for example, `0004_integrity_and_operational_indexes.sql` tightening `uq_receipts_source_msg` and non-blank checks after `0001_initial_schema.sql`) preserves an append-only, timestamped audit record in `schema_migrations` showing exactly when each structural state existed and why it evolved.
### Recorded Live Migration & Ledger Verification (`Sprint Month 3-2`, `2026-12-11`)
```text
$ npm run db:reset -- --confirm-local-reset
{"target":"harvest_dev@localhost:5432/harvestledger_test","reset":true,"newlyApplied":["0001_initial_schema","0002_seed_synthetic_domain","0003_inventory_effects_and_reconciliation","0004_integrity_and_operational_indexes"]}
$ npm run db:status
{"target":"harvest_dev@localhost:5432/harvestledger_test","appliedCount":4,"pendingCount":0,"applied":[{"version":"0001_initial_schema","appliedAt":"2026-12-11T11:43:08.771Z"},{"version":"0002_seed_synthetic_domain","appliedAt":"2026-12-11T11:43:08.988Z"},{"version":"0003_inventory_effects_and_reconciliation","appliedAt":"2026-12-11T11:43:09.017Z"},{"version":"0004_integrity_and_operational_indexes","appliedAt":"2026-12-11T11:43:09.053Z"}],"pending":[]}
$ npm run db:migrate
{"target":"harvest_dev@localhost:5432/harvestledger_test","newlyApplied":[],"alreadyApplied":["0001_initial_schema","0002_seed_synthetic_domain","0003_inventory_effects_and_reconciliation","0004_integrity_and_operational_indexes"]}
```
### Initial Schema Baseline (`db/migrations/0001_initial_schema.sql`) & Ledger (`src/db/migrator.ts`)
- **Migration Ledger (`ensureMigrationsTable` in `src/db/migrator.ts`):**
  ```sql
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version    VARCHAR(128) PRIMARY KEY,
    checksum   CHAR(64)     NOT NULL,
    applied_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
  );
  ```
- **Initial Persistence Baseline (`suppliers` and `products` in `db/migrations/0001_initial_schema.sql`):**
  ```sql
  CREATE TABLE IF NOT EXISTS suppliers (
    supplier_id   VARCHAR(64)  PRIMARY KEY,
    supplier_code VARCHAR(64)  NOT NULL UNIQUE,
    name          VARCHAR(160) NOT NULL,
    status        VARCHAR(24)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS products (
    sku          VARCHAR(64)  PRIMARY KEY,
    name         VARCHAR(160) NOT NULL,
    default_unit VARCHAR(32)  NOT NULL,
    status       VARCHAR(24)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISCONTINUED')),
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
  );
  ```
  Both tables define stable primary keys (`supplier_id`, `sku`), unique business identifiers (`supplier_code UNIQUE`, `sku PRIMARY KEY`), status domain checks, and `TIMESTAMPTZ` `created_at` / `updated_at` audit timestamps, followed in `0001_initial_schema.sql` by `supplier_products`, `stock_snapshots`, `warehouse_receipts`, `inventory_ledger_entries`, `reconciliation_results`, and `idempotency_records`.
### Recorded Consecutive Migration Runs, Status & Table Usability Verification (`2026-12-11`)
Executed from a fresh empty `public` schema on local PostgreSQL 16 (`harvestledger_test`):
```text
# Run 1: Apply all pending numbered migrations into schema_migrations
$ npm run db:migrate
{"target":"harvest_dev@localhost:5432/harvestledger_test","newlyApplied":["0001_initial_schema","0002_seed_synthetic_domain","0003_inventory_effects_and_reconciliation","0004_integrity_and_operational_indexes"],"alreadyApplied":[]}
# Run 2: Immediate repeat run confirms idempotency (0 newly applied, 4 already applied)
$ npm run db:migrate
{"target":"harvest_dev@localhost:5432/harvestledger_test","newlyApplied":[],"alreadyApplied":["0001_initial_schema","0002_seed_synthetic_domain","0003_inventory_effects_and_reconciliation","0004_integrity_and_operational_indexes"]}
# Inspect recorded migration state
$ npm run db:status
{"target":"harvest_dev@localhost:5432/harvestledger_test","appliedCount":4,"pendingCount":0,"applied":[{"version":"0001_initial_schema","appliedAt":"2026-12-11T11:53:42.766Z"},{"version":"0002_seed_synthetic_domain","appliedAt":"2026-12-11T11:53:43.057Z"},{"version":"0003_inventory_effects_and_reconciliation","appliedAt":"2026-12-11T11:53:43.179Z"},{"version":"0004_integrity_and_operational_indexes","appliedAt":"2026-12-11T11:53:43.437Z"}],"pending":[]}
# Query schema_migrations, suppliers, and products to confirm usability
{"ledger":[{"version":"0001_initial_schema","checksum_len":64},{"version":"0002_seed_synthetic_domain","checksum_len":64},{"version":"0003_inventory_effects_and_reconciliation","checksum_len":64},{"version":"0004_integrity_and_operational_indexes","checksum_len":64}],"suppliers":[{"supplier_id":"sup_gvp_001","supplier_code":"GVP-NORTH-01","name":"Green Valley Produce","status":"ACTIVE"},{"supplier_id":"sup_riv_003","supplier_code":"RIV-WEST-03","name":"Riverbend Orchards","status":"ACTIVE"},{"supplier_id":"sup_sun_002","supplier_code":"SUN-EAST-02","name":"Sunrise Farms Cooperative","status":"ACTIVE"}],"products":[{"sku":"sku_apple_gala_crate","name":"Gala Apples - Standard Crate","default_unit":"crates","status":"ACTIVE"},{"sku":"sku_tomato_roma_crate","name":"Roma Tomatoes - Standard Crate","default_unit":"crates","status":"ACTIVE"}]}
```
### Existing-Database Repeatability Verification (Original `0001` Checksum, No Reset -- `2026-12-11`)
Executed twice consecutively against `harvestledger_test` with the restored original `0001_initial_schema.sql` already recorded in `schema_migrations` (no reset performed):
```text
$ npm run db:migrate
{"target":"harvest_dev@localhost:5432/harvestledger_test","newlyApplied":[],"alreadyApplied":["0001_initial_schema","0002_seed_synthetic_domain","0003_inventory_effects_and_reconciliation","0004_integrity_and_operational_indexes"]}
$ npm run db:migrate
{"target":"harvest_dev@localhost:5432/harvestledger_test","newlyApplied":[],"alreadyApplied":["0001_initial_schema","0002_seed_synthetic_domain","0003_inventory_effects_and_reconciliation","0004_integrity_and_operational_indexes"]}
$ npm run db:status
{"target":"harvest_dev@localhost:5432/harvestledger_test","appliedCount":4,"pendingCount":0,"applied":[{"version":"0001_initial_schema","appliedAt":"2026-12-11T12:06:00.314Z"},{"version":"0002_seed_synthetic_domain","appliedAt":"2026-12-11T12:06:00.442Z"},{"version":"0003_inventory_effects_and_reconciliation","appliedAt":"2026-12-11T12:06:00.470Z"},{"version":"0004_integrity_and_operational_indexes","appliedAt":"2026-12-11T12:06:00.506Z"}],"pending":[]}
```

### Complete 6-Migration Snapshot Verification & Ledger-Placement Resolution (`0001`--`0006`)
- **Formal Resolution of Initial-Migration Ledger Placement vs. Immutable Applied History:**
  - `db/migrations/0001_initial_schema.sql` (`SHA-256: 661f6a5b72c05f37e910fcb0adee86ba60ea450c943f4c0c3506decdf5aa58d5`) was already committed and applied in prior sprint history. Rewriting `0001_initial_schema.sql` to insert `CREATE TABLE schema_migrations` would alter its checksum and break existing databases.
  - Instead, the ledger lifecycle is satisfied without modifying `0001`: (1) `ensureMigrationsTable()` (`src/db/migrator.ts`) executes `CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(128) PRIMARY KEY, checksum CHAR(64) NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())` idempotently before reading `schema_migrations` so a fresh database records `0001_initial_schema` once on its first run; and (2) `db/migrations/0006_schema_migrations_ledger_baseline.sql` codifies that same `CREATE TABLE IF NOT EXISTS schema_migrations (...)` DDL inside the ordered SQL migration stream (`0001`--`0006`).
- **Recorded Two-Run Execution, Status & Live Table Query on Fresh Disposable Database (`harvestledger_test`):**
  ```text
  # Run 1: Applies all 6 migrations (0001..0006) in order and records each once in schema_migrations
  $ npm run db:migrate
  {"target":"harvest_dev@localhost:5432/harvestledger_test","newlyApplied":["0001_initial_schema","0002_seed_synthetic_domain","0003_inventory_effects_and_reconciliation","0004_integrity_and_operational_indexes","0005_baseline_schema_verification_comments","0006_schema_migrations_ledger_baseline"],"alreadyApplied":[]}

  # Run 2: Immediate repeat run applies nothing new (newlyApplied:)
  $ npm run db:migrate
  {"target":"harvest_dev@localhost:5432/harvestledger_test","newlyApplied":[],"alreadyApplied":["0001_initial_schema","0002_seed_synthetic_domain","0003_inventory_effects_and_reconciliation","0004_integrity_and_operational_indexes","0005_baseline_schema_verification_comments","0006_schema_migrations_ledger_baseline"]}

  # Inspect migration status (6 applied, 0 pending)
  $ npm run db:status
  {"target":"harvest_dev@localhost:5432/harvestledger_test","appliedCount":6,"pendingCount":0,"applied":[{"version":"0001_initial_schema","appliedAt":"2026-12-11T14:28:45.075Z"},{"version":"0002_seed_synthetic_domain","appliedAt":"2026-12-11T14:28:45.245Z"},{"version":"0003_inventory_effects_and_reconciliation","appliedAt":"2026-12-11T14:28:45.276Z"},{"version":"0004_integrity_and_operational_indexes","appliedAt":"2026-12-11T14:28:45.346Z"},{"version":"0005_baseline_schema_verification_comments","appliedAt":"2026-12-11T14:28:45.438Z"},{"version":"0006_schema_migrations_ledger_baseline","appliedAt":"2026-12-11T14:28:45.445Z"}],"pending":[]}

  # Query schema_migrations, suppliers, and products to confirm usability
  {"ledger":[{"version":"0001_initial_schema","checksum_len":64},{"version":"0002_seed_synthetic_domain","checksum_len":64},{"version":"0003_inventory_effects_and_reconciliation","checksum_len":64},{"version":"0004_integrity_and_operational_indexes","checksum_len":64},{"version":"0005_baseline_schema_verification_comments","checksum_len":64},{"version":"0006_schema_migrations_ledger_baseline","checksum_len":64}],"suppliers":[{"supplier_id":"sup_gvp_001","supplier_code":"GVP-NORTH-01","name":"Green Valley Produce","status":"ACTIVE"},{"supplier_id":"sup_riv_003","supplier_code":"RIV-WEST-03","name":"Riverbend Orchards","status":"ACTIVE"},{"supplier_id":"sup_sun_002","supplier_code":"SUN-EAST-02","name":"Sunrise Farms Cooperative","status":"ACTIVE"}],"products":[{"sku":"sku_apple_gala_crate","name":"Gala Apples - Standard Crate","default_unit":"crates","status":"ACTIVE"},{"sku":"sku_tomato_roma_crate","name":"Roma Tomatoes - Standard Crate","default_unit":"crates","status":"ACTIVE"}]}

  # Guarded live PostgreSQL integration test suite (tests/migration-workflow.test.ts)
  $ DATABASE_URL="postgresql://harvest_dev:<local-only>@localhost:5432/harvestledger_test" TEST_DB_RESET=true npx vitest run tests/migration-workflow.test.ts
  Test Files  1 passed (1)
       Tests  5 passed (5)
  ```

### Initial SQL Baseline (`db/baseline/0001_initial_baseline.sql`) & Existing-Database Compatibility
- **Consistent Fresh Initialization (`db:status` -> `db:migrate` or `db:migrate` Directly):** `getMigrationStatus()` handles missing `schema_migrations` (`42P01`) without creating an empty ledger side-effect. Whether a fresh database runs `npm run db:status` first or `npm run db:migrate` directly, `applyMigrations()` verifies `db/baseline/0001_initial_baseline.sql` against its SHA-256 (`774c24ea3bd7ab826cf11448aeb55cce1860c5e1fe743f9582359bea12ad77dd`) and equivalence to `db/migrations/0001_initial_schema.sql`, executes `db/baseline/0001_initial_baseline.sql` (creating `schema_migrations`, `suppliers`, `products`, and all initial tables), and records `0001_initial_schema` (`661f6a5b72c05f37e910fcb0adee86ba60ea450c943f4c0c3506decdf5aa58d5`) before applying `0002`--`0006`.
- **Baseline Tamper Detection & Existing-Database Compatibility:** Any modification to `db/baseline/0001_initial_baseline.sql` or `db/migrations/0001_initial_schema.sql` aborts immediately with a checksum mismatch. Existing databases that already recorded `0001_initial_schema` keep their exact recorded checksum and apply only pending migrations.
- **Recorded `db:status` -> `db:migrate` -> `db:migrate` Output (`harvestledger_test`):**
  ```text
  $ npm run db:status
  {"target":"harvest_dev@localhost:5432/harvestledger_test","appliedCount":0,"pendingCount":6,"applied":[],"pending":["0001_initial_schema","0002_seed_synthetic_domain","0003_inventory_effects_and_reconciliation","0004_integrity_and_operational_indexes","0005_baseline_schema_verification_comments","0006_schema_migrations_ledger_baseline"]}

  $ npm run db:migrate
  {"target":"harvest_dev@localhost:5432/harvestledger_test","newlyApplied":["0001_initial_schema","0002_seed_synthetic_domain","0003_inventory_effects_and_reconciliation","0004_integrity_and_operational_indexes","0005_baseline_schema_verification_comments","0006_schema_migrations_ledger_baseline"],"alreadyApplied":[]}

  $ npm run db:migrate
  {"target":"harvest_dev@localhost:5432/harvestledger_test","newlyApplied":[],"alreadyApplied":["0001_initial_schema","0002_seed_synthetic_domain","0003_inventory_effects_and_reconciliation","0004_integrity_and_operational_indexes","0005_baseline_schema_verification_comments","0006_schema_migrations_ledger_baseline"]}

  $ npm run db:status
  {"target":"harvest_dev@localhost:5432/harvestledger_test","appliedCount":6,"pendingCount":0,"applied":[{"version":"0001_initial_schema","appliedAt":"2026-12-11T20:06:36.118Z"},{"version":"0002_seed_synthetic_domain","appliedAt":"2026-12-11T20:06:36.603Z"},{"version":"0003_inventory_effects_and_reconciliation","appliedAt":"2026-12-11T20:06:36.645Z"},{"version":"0004_integrity_and_operational_indexes","appliedAt":"2026-12-11T20:06:36.694Z"},{"version":"0005_baseline_schema_verification_comments","appliedAt":"2026-12-11T20:06:36.841Z"},{"version":"0006_schema_migrations_ledger_baseline","appliedAt":"2026-12-11T20:06:36.865Z"}],"pending":[]}
  ```
