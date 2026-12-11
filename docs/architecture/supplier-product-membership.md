# Supplier-Product Membership Specification
## 1. Purpose & Operational Role
Before a supplier stock snapshot or warehouse receipt can be accepted for reconciliation, HarvestLedger must verify not only that the **supplier** and **product** exist independently, but that the **specific supplier is authorized to supply that specific product**.
Modeling explicit **supplier-product membership** (`supplier_products`) prevents unapproved or misconfigured pairings from entering warehouse intake while giving operations clear diagnostics when a submission fails.
---
## 2. Relational Design: Composite Uniqueness & Foreign Keys
### 2.1 `supplier_products` Membership Table
| Column | Type | Null | Constraint / Default | Role |
| :--- | :--- | :--- | :--- | :--- |
| `membership_id` | `VARCHAR(64)` | NO | `PRIMARY KEY` | Surrogate audit identifier (e.g., `spm_gvp_tomato_01`). |
| `supplier_id` | `VARCHAR(64)` | NO | `FOREIGN KEY -> suppliers(supplier_id) ON DELETE RESTRICT` | References a registered supplier; prevents deleting suppliers with active product links. |
| `sku` | `VARCHAR(64)` | NO | `FOREIGN KEY -> products(sku) ON DELETE RESTRICT` | References a registered product SKU; prevents deleting catalog products in use. |
| `status` | `VARCHAR(24)` | NO | `CHECK (status IN ('ACTIVE', 'SUSPENDED'))` | Enables suspending a specific supplier-product pairing without deleting history. |
| `created_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Timestamp when membership was granted in UTC. |
| `updated_at` | `TIMESTAMPTZ` | NO | `DEFAULT NOW()` | Timestamp of last membership status update in UTC. |
### 2.2 Composite Uniqueness & Downstream Composite Foreign Keys
- **Composite Uniqueness (`UNIQUE (supplier_id, sku)`):** Guarantees a supplier cannot be registered twice for the same product SKU, while allowing **multiple suppliers** (e.g., `sup_gvp_001` and `sup_sun_002`) to sell the **same product** (`sku_tomato_roma_crate`).
- **Downstream Enforcement on `warehouse_receipts` (and `supplier_stock_snapshots`):** Downstream tables carry `(supplier_id, sku)` and enforce a **composite foreign key** `FOREIGN KEY (supplier_id, sku) REFERENCES supplier_products (supplier_id, sku)`. Even if an application check is bypassed, PostgreSQL blocks any receipt whose `(supplier_id, sku)` pair is not an approved membership.
---
## 3. Initial SQL Migration Sketch (Applied in Sprint 2 Migration Task)
    -- Sketch: db/migrations/001_supplier_product_membership.sql
    CREATE TABLE suppliers (
      supplier_id   VARCHAR(64)  PRIMARY KEY,
      supplier_code VARCHAR(64)  NOT NULL UNIQUE,
      name          VARCHAR(160) NOT NULL,
      status        VARCHAR(24)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
      created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    );
    CREATE TABLE products (
      sku          VARCHAR(64)  PRIMARY KEY,
      name         VARCHAR(160) NOT NULL,
      default_unit VARCHAR(32)  NOT NULL,
      status       VARCHAR(24)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISCONTINUED')),
      created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
      updated_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    );
    CREATE TABLE supplier_products (
      membership_id VARCHAR(64) PRIMARY KEY,
      supplier_id   VARCHAR(64) NOT NULL REFERENCES suppliers(supplier_id) ON DELETE RESTRICT,
      sku           VARCHAR(64) NOT NULL REFERENCES products(sku) ON DELETE RESTRICT,
      status        VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_supplier_products_supplier_sku UNIQUE (supplier_id, sku)
    );
    ALTER TABLE warehouse_receipts
      ADD CONSTRAINT fk_warehouse_receipts_supplier_product
      FOREIGN KEY (supplier_id, sku)
      REFERENCES supplier_products (supplier_id, sku);
---
## 4. Distinguishing Missing IDs vs. Unauthorized Pairings
| Failure Condition | Example Input | Error Code | HTTP Status | Operational Meaning |
| :--- | :--- | :--- | :--- | :--- |
| **Unknown Supplier ID** | `supplierId = "sup_unknown_999"`, `sku = "sku_tomato_roma_crate"` | `UNKNOWN_SUPPLIER` | `404 Not Found` | Supplier ID does not exist in `suppliers`; onboarding or ID correction required. |
| **Unknown Product SKU** | `supplierId = "sup_gvp_001"`, `sku = "sku_unknown_mango"` | `UNKNOWN_PRODUCT` | `404 Not Found` | Product SKU does not exist in `products`; catalog registration required. |
| **Unlinked Supplier-Product Pairing** | `supplierId = "sup_riv_003"` (registered), `sku = "sku_tomato_roma_crate"` (registered), no `supplier_products` row | `UNLINKED_SUPPLIER_PRODUCT` | `422 Unprocessable Entity` | Both master records exist, but `sup_riv_003` is not authorized to supply `sku_tomato_roma_crate`. |
| **Suspended Membership** | `sup_gvp_001` + `sku_pepper_bell_crate` (`status = 'SUSPENDED'`) | `SUSPENDED_SUPPLIER_PRODUCT` | `422 Unprocessable Entity` | Pairing exists historically but is currently suspended from intake. |
