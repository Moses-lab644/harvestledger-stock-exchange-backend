# Traceable Reference Data Model & Idempotent Seeding (`0007`)
## 1. Synthetic Scenario Entities (Zero Real PII or Production Identifiers)
- **Suppliers (`suppliers`):**
  - `sup_gvp_001` (`GVP-NORTH-01`) -- Green Valley Produce (`ACTIVE`)
  - `sup_sun_002` (`SUN-EAST-02`) -- Sunrise Farms Cooperative (`ACTIVE`)
  - `sup_riv_003` (`RIV-WEST-03`) -- Riverbend Orchards (`ACTIVE`)
- **Products (`products`):**
  - `sku_tomato_roma_crate` -- Roma Tomatoes - Standard Crate (`crates`, `ACTIVE`)
  - `sku_apple_gala_crate` -- Gala Apples - Standard Crate (`crates`, `ACTIVE`)
- **Warehouses (`warehouses`, added in `0007_warehouses_and_traceable_references.sql`):**
  - `wh_ndc_014` (`NDC-NORTH-14`) -- Northside Distribution Centre (`NORTH-01`, `ACTIVE`)
  - `wh_sgc_021` (`SGC-SOUTH-21`) -- Southgate Cold Storage (`SOUTH-02`, `ACTIVE`)
- **Supplier-Product Memberships (`supplier_products`):**
  - `spm_gvp_tomato_01` (`sup_gvp_001` -> `sku_tomato_roma_crate`)
  - `spm_sun_tomato_02` (`sup_sun_002` -> `sku_tomato_roma_crate`)
  - `spm_riv_apple_03` (`sup_riv_003` -> `sku_apple_gala_crate`)
## 2. Relational Integrity & Traceability Rules
- **Primary Keys & Unique Business Identifiers:** `warehouses` enforces `warehouse_id PRIMARY KEY`, `warehouse_code NOT NULL UNIQUE`, `NOT NULL` on `name` and `region_code`, status domain `CHECK (status IN ('ACTIVE', 'INACTIVE'))`, non-blank `CHECK` constraints, and `TIMESTAMPTZ` `created_at` / `updated_at` audit columns.
- **End-to-End Traceability Foreign Keys:** `stock_snapshots` and `warehouse_receipts` enforce foreign keys to `suppliers(supplier_id)`, `products(sku)`, and `warehouses(warehouse_id)` (`fk_stock_snapshots_warehouse`, `fk_warehouse_receipts_warehouse`) so no snapshot or receipt can reference an unknown supplier, product, or warehouse.
- **Targeted Operational Index (`idx_warehouses_status_code`) & Maintenance Trade-off:**
  - **Query Pattern & Read Benefit:** Composite B-tree index `ON warehouses (status, warehouse_code)` avoids sequential scans when resolving active facilities by business identifier (`SELECT warehouse_id, name, region_code FROM warehouses WHERE status = 'ACTIVE' AND warehouse_code = $1`) during inbound warehouse receipt and stock snapshot intake.
  - **Storage & Write-Maintenance Cost:** Consumes additional B-tree disk and shared-buffer memory and incurs extra write work from PostgreSQL to maintain index entries whenever rows are inserted, deleted, or updated on `status` or `warehouse_code`. Because `warehouses` is a low-churn, read-heavy reference table, the read-lookup gain outweighs the minimal write overhead.
## 3. Idempotent Seed Command & Recorded Integrity Verification
```text
\$ npm run db:migrate
{"target":"harvest_dev@localhost:5432/harvestledger_test","newlyApplied":["0007_warehouses_and_traceable_references"],"alreadyApplied":["0001_initial_schema","0002_seed_synthetic_domain","0003_inventory_effects_and_reconciliation","0004_integrity_and_operational_indexes","0005_baseline_schema_verification_comments","0006_schema_migrations_ledger_baseline"]}
\$ npm run db:seed
{"target":"harvest_dev@localhost:5432/harvestledger_test","seeded":true,"counts":{"suppliers":3,"products":2,"warehouses":2,"supplierProducts":3}}
# Second consecutive seed run confirms idempotency (identical counts, zero duplicates)
\$ npm run db:seed
{"target":"harvest_dev@localhost:5432/harvestledger_test","seeded":true,"counts":{"suppliers":3,"products":2,"warehouses":2,"supplierProducts":3}}
```
