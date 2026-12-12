# Local setup

## Prerequisites
- Node.js 20.12 or newer (`node -v`)
- npm (bundled with Node)
- PostgreSQL 14 or newer, installed locally

## 1. Create the local database
Using `psql` as a PostgreSQL superuser:

```sql
CREATE USER harvest_dev WITH PASSWORD 'change-me-local-only';
CREATE DATABASE harvestledger_dev OWNER harvest_dev;
```

These are synthetic local credentials. Never reuse real or production secrets.

## 2. Configure the environment
```bash
cp .env.example .env        # PowerShell: Copy-Item .env.example .env
```
Open `.env` and set `DATABASE_URL` to your own local value. `.env.example` leaves it blank on purpose; for the synthetic user from step 1 it looks like `postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_dev`.
`.env` is git-ignored; only `.env.example` is committed.

| Variable | Required | Notes |
|---|---|---|
| `PORT` | no | HTTP port, default 3000 |
| `HOST` | no | Bind address |
| `DATABASE_URL` | yes | `postgresql://USER:PASSWORD@HOST:PORT/DATABASE` |
| `PGSSLMODE` | no | `disable` for local loopback development (see the TLS policy below) |
| `NODE_ENV` | no | Environment name shown in startup records, default `development` |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` | no | Separate settings the configuration loader also reads |

If `DATABASE_URL` is missing or malformed, the config loader
(`src/config/database.ts`) throws a clear `ConfigError`. It does not connect
to the database; startup code decides when to do that.

## 3. Install and run
```bash
npm install
npm run dev      # watch mode
npm run build    # compile TypeScript to dist/
npm start        # run the compiled build
npm test         # run the Vitest suite
npm run coverage   # run tests with a coverage report (written to coverage/)
```

## Check that it works
With the server running, check it from a second terminal:

C:\Users\HP\desktop\harvestledger-stock-exchange-backend\docs\local-setup.mdtext
GET http://localhost:3000/health        -> 200 {"status":"ok","service":"harvestledger-exchange-api"}
GET http://localhost:3000/api/v1/health -> versioned health and readiness report
C:\Users\HP\desktop\harvestledger-stock-exchange-backend\docs\local-setup.md

The snapshot endpoint is `POST /api/v1/stock-snapshots`; see [API v1 Integration Contract](api/v1-integration-contract.md) for its request and response fields.

## Tests that need PostgreSQL
`npm test` passes without a database: the PostgreSQL integration tests are skipped unless both variables below are set. They must point at a **throwaway** database, because the tests reset its schema.

C:\Users\HP\desktop\harvestledger-stock-exchange-backend\docs\local-setup.mdpowershell
$env:DATABASE_URL = "postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_test"
$env:TEST_DB_RESET = "true"
npm test
Remove-Item Env:DATABASE_URL
Remove-Item Env:TEST_DB_RESET
C:\Users\HP\desktop\harvestledger-stock-exchange-backend\docs\local-setup.md

Use `harvestledger_test` only, never a database holding data you want to keep, and clear both variables afterwards.

## Troubleshooting
- **"Missing required setting DATABASE_URL"**: `.env` is missing or incomplete; repeat step 2.
- **Vitest "Cannot find native binding"**: delete `node_modules` and `package-lock.json`, run `npm install`
  again, and check that `node -v` is 20.12 or newer.
- **PowerShell**: `rm -rf` does not work; use `Remove-Item -Recurse -Force node_modules`.
## 4. Database Migrations
See [PostgreSQL Migration Workflow, Recovery & Ordering Rules](database/migrations.md) for `npm run db:migrate`, `npm run db:status`, and restricted local database reset instructions.
### Password & Default TLS Policy (`src/config/database.ts`)
- **Password Required:** Both `DATABASE_URL` and `PGPASSWORD` require a non-empty password (matching `CREATE USER harvest_dev WITH PASSWORD '...'`). Missing or blank passwords fail fast at startup with `ConfigError` naming `DATABASE_URL` or `PGPASSWORD` without printing secret values.
- **Secure Default TLS Mode:** When `PGSSLMODE` / `?sslmode=` is omitted, loopback hosts (`localhost`, `127.0.0.1`, `::1`) default to `disable` (`ssl: false`), while non-local hosts default to `verify-full` (`ssl: { rejectUnauthorized: true }`) so remote server certificates are verified by default.
- **Pool Lifecycle (`src/app.ts` & `src/persistence/postgres-pool.ts`):** `buildApp()` parses typed `PostgresConnectionConfig` (`host`, `port`, `database`, `user`, `password`, `sslMode`) at the composition root, instantiates a bounded `pg.Pool`, injects `PostgresPersistenceReadinessProbe` (`SELECT 1 AS ok`) into `/api/v1/health`, and closes the pool cleanly during `app.close()`.
### Recorded Live Local PostgreSQL Readiness & Failure Walkthrough (`2026-12-10`)
1. **Reachable Local PostgreSQL (`HTTP 200 OK`):**
   - Command: `PORT=3095 HOST=127.0.0.1 DATABASE_URL=postgresql://<local-user>:<local-password>@localhost:5432/postgres PGSSLMODE=disable npm run dev`
   - Request: `GET http://localhost:3095/api/v1/health` with header `x-request-id: corr-live-pg-ready-200`
   - Response (`HTTP 200 OK`, `x-request-id: corr-live-pg-ready-200`):
     `{"status":"ok","service":"harvestledger-exchange-api","apiVersion":"v1","requestId":"corr-live-pg-ready-200","liveness":{"status":"alive"},"readiness":{"status":"ready","httpReady":true,"databaseChecked":true,"reason":"PostgreSQL connectivity verified"}}`
   - Correlated Structured Log (`requestId: "corr-live-pg-ready-200"`):
     `{"level":30,"requestId":"corr-live-pg-ready-200","method":"GET","route":"/api/v1/health","statusCode":200,"msg":"HTTP request completed"}`
2. **Intentionally Unreachable PostgreSQL (`HTTP 503 Service Unavailable`):**
   - Command: `PORT=3096 HOST=127.0.0.1 DATABASE_URL=postgresql://<local-user>:<local-password>@127.0.0.1:1/harvestledger_dev PGSSLMODE=disable npm run dev`
   - Request: `GET http://localhost:3096/api/v1/health` with header `x-request-id: corr-live-pg-fail-503`
   - Response (`HTTP 503 Service Unavailable`, `x-request-id: corr-live-pg-fail-503`):
     `{"status":"not_ready","service":"harvestledger-exchange-api","apiVersion":"v1","requestId":"corr-live-pg-fail-503","liveness":{"status":"alive"},"readiness":{"status":"not_ready","httpReady":true,"databaseChecked":true,"reason":"Persistence dependency is currently unreachable"}}`
   - Correlated Structured Log (`requestId: "corr-live-pg-fail-503"`):
     `{"level":40,"requestId":"corr-live-pg-fail-503","method":"GET","route":"/api/v1/health","statusCode":503,"livenessStatus":"alive","readinessStatus":"not_ready","diagnosticDetail":"connect ECONNREFUSED 127.0.0.1:1","msg":"Persistence readiness check reported dependency unreachable"}`
