# Test command verification
Command: `npm test` (runs `vitest run`). Recorded 2026-12-09 12:23.
| Run | Change | Exit code | Result |
|---|---|---|---|
| 1. Baseline | none | 0 | 12 tests pass |
| 2. Failure check | health test expected status changed from 200 to 201 | 1 | 1 test fails (expected 200 to be 201), non-zero exit |
| 3. Restored | assertion restored to 200 | 0 | 12 tests pass |
A zero exit code means success and a non-zero code means failure, so callers
(CI, scripts) can detect broken tests.
## Sprint Month 3-1 Persistence Readiness & Recovery Run (`2026-12-10`)
- `npm run build` (`tsc`): exit code `0`.
- `npm test` (`vitest run`): exit code `0` — **`18 passed | 1 skipped (19)`** test files, **`71 passed | 7 skipped (78)`** tests.
### Passing Suites Executed (`18 passed` files, `71 passed` tests)
All application, HTTP API contract, configuration validation, centralized error-handling, and persistence-readiness/recovery tests executed and passed with exit code `0`:
- `tests/persistence-readiness-recovery.test.ts` (1 passed)
- `tests/v1-health-contract.test.ts` (5 passed)
- `tests/centralized-error-handling.test.ts` (4 passed)
- `tests/composition-structure.test.ts` (4 passed)
- `tests/v1-http-boundary.test.ts` (7 passed)
- `tests/v1-contract-schemas.test.ts` (5 passed)
- `tests/health.test.ts` (1 passed)
- `tests/not-found.test.ts` (3 passed)
- `tests/database-config.test.ts` (8 passed)
- `tests/startup-log.test.ts` (5 passed)
- `tests/env-file.test.ts` (4 passed)
- `tests/repo-hygiene.test.ts` (3 passed)
- `tests/migrations.test.ts` (7 passed)
- `tests/duplicate-receipt-concurrency.test.ts` (2 passed)
- `tests/supplier-product-membership.test.ts` (6 passed)
- `tests/domain-migration-seed.test.ts` (3 unit tests passed)
- `tests/inventory-effects-reconciliation.test.ts` (2 unit tests passed)
- `tests/operational-query-tuning.test.ts` (1 unit test passed)
### Explicitly Identified Skipped Tests (`1 skipped` file, `7 skipped` tests)
All 7 skipped tests are live PostgreSQL 16 schema/migration integration tests gated by `describe.skipIf(!canRunDedicatedTestDb)` (requiring `DATABASE_URL` and `TEST_DB_RESET=true` against a disposable `harvestledger_test` database) and are outside the application, HTTP API, configuration, error-handling, and readiness-boundary requirements:
1. `tests/end-to-end-schema-plan.test.ts` (skipped file — 2 tests):
   - `executes the production db:migrate command from an empty schema, verifies idempotent re-run, and verifies every link in the trace`
   - `rejects broken references, invalid quantities/math, duplicate identities, and invalid processing states`
2. `tests/operational-query-tuning.test.ts` (2 skipped tests):
   - `reproduces pre-0004 cross-warehouse duplicate source_message_id acceptance and proves post-0004 rejection + nonblank checks`
   - `uses targeted operational indexes under representative synthetic volume (2,500 rows)`
3. `tests/inventory-effects-reconciliation.test.ts` (2 skipped tests):
   - `enforces variance math, signed effects, (receipt_id, effect_type) uniqueness, audit timestamps, and indirect joins`
   - `backfills truthful source_message_id per receipt when upgrading pre-0003 ledger rows`
4. `tests/domain-migration-seed.test.ts` (1 skipped test):
   - `applies 0001 + 0002 on harvestledger_test and enforces all FK and unique constraints`
### Independent Local Startup & `/api/v1/health` Verification (`2026-12-10`)
Started the service via `npm run dev` with valid local configuration (database connection string omitted from this log):
- **Startup log:**
  - `{"level":30,"environment":"development","port":3099,"databaseConfig":"valid","msg":"Startup configuration validated"}`
  - `{"level":30,"msg":"Server listening at http://127.0.0.1:3099"}`
- **Health request (`GET http://127.0.0`):**
  - HTTP status: `200`
  - Response readiness fields: `"status":"ok"`, `"apiVersion":"v1"`, `"liveness":{"status":"alive"}`, `"readiness":{"status":"http_ready_only","httpReady":true,"databaseChecked":false,...}`