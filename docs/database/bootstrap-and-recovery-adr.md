# Architecture Decision Record: Explicit CLI Migration Workflow vs. Startup Migrations
## Status
Accepted
## Context
The HarvestLedger Supplier Stock Exchange requires repeatable PostgreSQL schema evolution across local development, automated CI verification, and multi-instance production deployments. When a schema change fails mid-flight, operators need clear fault attribution, atomic rollback, and a safe recovery path that never mutates already-applied migration history.
## Decision
Use an **explicit, forward-only CLI migration workflow (`npm run db:migrate`, `npm run db:status`, `npm run db:seed`, and `npm run db:bootstrap-verify`)** executed as a dedicated release/bootstrap step separate from Fastify HTTP server startup (`npm start`).
## Alternative Considered
- **Automatic Migrations During Fastify Startup:** Running `applyMigrations()` automatically inside `startServer()` (`src/server.ts`) before binding the HTTP port.
## Trade-Off Analysis & Evidence from Bootstrap / Fault-Recovery Verification
1. **Deployment Predictability & Multi-Instance Safety:**
   - *Explicit CLI Workflow:* Schema changes run once in a controlled deployment step before new API instances receive traffic. Multiple Fastify replicas starting concurrently do not contend on PostgreSQL DDL locks or block HTTP liveness startup.
   - *Startup Migrations Alternative:* Concurrent container startups race on schema locks, and a slow or failing migration delays or crash-loops the HTTP process across every replica.
2. **Failure Attribution & Safe Recovery Without Editing History:**
   - *Evidence (`tests/bootstrap-and-recovery.test.ts`):* Introducing a controlled invalid migration (`0008_invalid_schema_fault.sql` referencing `non_existent_harvest_table`) causes `applyMigrations()` to abort cleanly, roll back `0008`'s transaction, and leave `schema_migrations` intact with `0001`--`0007` recorded and `0008_invalid_schema_fault` unrecorded (`pending: ["0008_invalid_schema_fault"]`). Removing or fixing the invalid migration file and rerunning `applyMigrations()` + `seedTraceableReferenceData()` recovers immediately without editing applied ledger rows.
   - *Startup Migrations Alternative:* Couples schema failure diagnostics to HTTP process crash logs and blurs whether a pod failed due to bad configuration, network outage, or invalid SQL DDL.
3. **End-to-End Fresh-Bootstrap Evidence (`npm run db:bootstrap-verify`):**
   ```text
   \$ DATABASE_URL="postgresql://harvest_dev:<local-only>@localhost:5432/harvestledger_test" TEST_DB_RESET=true npm run db:bootstrap-verify
   {"target":"harvest_dev@localhost:5432/harvestledger_test","migrationsApplied":["0001_initial_schema","0002_seed_synthetic_domain","0003_inventory_effects_and_reconciliation","0004_integrity_and_operational_indexes","0005_baseline_schema_verification_comments","0006_schema_migrations_ledger_baseline","0007_warehouses_and_traceable_references"],"appliedCount":7,"pendingCount":0,"seedCounts":{"suppliers":3,"products":2,"warehouses":2,"supplierProducts":3},"expectedRecords":{"supplierIds":["sup_gvp_001","sup_riv_003","sup_sun_002"],"productSkus":["sku_apple_gala_crate","sku_tomato_roma_crate"],"warehouseIds":["wh_ndc_014","wh_sgc_021"],"traceableReceipts":[{"receiptId":"rcpt_20261209_0118","supplierCode":"GVP-NORTH-01","sku":"sku_tomato_roma_crate","warehouseCode":"NDC-NORTH-14"},{"receiptId":"rcpt_20261209_0119","supplierCode":"SUN-EAST-02","sku":"sku_tomato_roma_crate","warehouseCode":"NDC-NORTH-14"},{"receiptId":"rcpt_20261209_0120","supplierCode":"RIV-WEST-03","sku":"sku_apple_gala_crate","warehouseCode":"NDC-NORTH-14"}]},"readiness":{"reachable":true,"checked":true,"reason":"PostgreSQL connectivity verified"},"healthHttpStatus":200,"integrityGuardsVerified":{"duplicateBusinessIdRejected":true,"missingRequiredValueRejected":true,"brokenForeignKeyRejected":true}}
```
