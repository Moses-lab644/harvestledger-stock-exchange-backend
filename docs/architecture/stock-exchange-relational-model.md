# Stock-Exchange Relational Model & Schema Decision
> **Scope Note:** This architecture and schema decision defines the relational model, keys, constraints, authoritative inventory effects, and concrete SQL DDL examples for the next sprint to implement as executable migrations.
---
## 1. Conceptual & Relational Entity-Relationship Model
    +-------------------+          +-------------------+
    |     suppliers     |          |     products      |
    +-------------------+          +-------------------+
    | PK supplier_id    |          | PK sku            |
    | UK supplier_code  |          |    name           |
    |    name           |          |    default_unit   |
    |    status         |          |    status         |
    +-------------------+          +-------------------+
              |                              |
              | 1                            | 1
              v N                            v N
    +--------------------------------------------------+
    |                supplier_products                 |
    +--------------------------------------------------+
    | PK membership_id                                 |
    | UK (supplier_id, sku)                            |
    | FK supplier_id -> suppliers(supplier_id)         |
    | FK sku         -> products(sku)                  |
    |    status ('ACTIVE' | 'SUSPENDED')               |
    +--------------------------------------------------+
              |                              |
              | FK (supplier_id, sku)        | FK (supplier_id, sku)
              v N                            v N
    +----------------------------------+   +------------------------------------------+
    |         stock_snapshots          |   |           warehouse_receipts             |
    +----------------------------------+   +------------------------------------------+
    | PK snapshot_id                   |   | PK receipt_id                            |
    | FK (supplier_id, sku)            |   | FK snapshot_id -> stock_snapshots        |
    | UK (supplier_id, source_message_id)  | UK (receipt_id, snapshot_id)             |
    |    source_version                |   | FK (supplier_id, sku)                    |
    |    warehouse_id                  |   | UK (supplier_id, external_receipt_ref)   |
    |    reported_quantity (>= 0)      |   | UK (warehouse_id, source_message_id)     |
    |    submitted_at (source UTC)     |   |    received_quantity (>= 1)              |
    |    status                        |   |    received_at (source UTC)              |
    +----------------------------------+   +------------------------------------------+
              |                                     |                       |
              |                                     | 1:1                   | 1:1
              |                                     v                       v
              |                            +-----------------------+   +-----------------------+
              +--------------------------->| reconciliation_results|   | inventory_ledger_     |
                FK (receipt_id,            +-----------------------+   | entries               |
                    snapshot_id)           | PK reconciliation_id  |   +-----------------------+
                                           | UK,FK receipt_id      |   | PK ledger_entry_id    |
                                           | FK snapshot_id        |   | UK receipt_id         |
                                           |    variance_quantity  |   |    warehouse_id       |
                                           |    status             |   |    sku                |
                                           |    follow_up_status   |   |    quantity_delta (>0)|
                                           +-----------------------+   +-----------------------+
---
## 2. Authoritative Inventory Effects vs. Informational Declarations
A core architectural boundary of the HarvestLedger Stock Exchange is separating **supplier availability declarations** from **authoritative warehouse stock movements**:
| Event / Table | Authority Level | Effect on Warehouse Inventory | Rationale |
| :--- | :--- | :--- | :--- |
| **`stock_snapshots`** (`reported_quantity`) | **Informational Declaration Only** | **Zero (`0`) inventory change.** Does *not* add sellable or allocatable stock to a warehouse. | A supplier snapshot represents produce prepared or dispatched upstream before physical arrival and dock inspection. |
| **`warehouse_receipts`** (`received_quantity`) | **Authoritative Physical Intake** | **Commits `+received_quantity` crates** into `inventory_ledger_entries` for `(warehouse_id, sku)` inside the same database transaction. | Physical dock verification at the distribution centre is the authoritative event confirming goods actually arrived intact. |
| **`reconciliation_results`** (`variance_quantity`) | **Audit & Discrepancy Record** | **Zero (`0`) additional inventory adjustment.** Records `received_quantity - reported_quantity` and flags shortages/overages for operational follow-up. | Prevents double-counting or corrupting physical stock balances while preserving a permanent audit trail of transit variance. |
---
## 3. Schema Decision & Key/Constraint Placement
1. **Master & Membership Keys (`suppliers`, `products`, `supplier_products`):**
   - `suppliers(supplier_id)` and `products(sku)` anchor canonical identity.
   - `supplier_products` enforces `UNIQUE (supplier_id, sku)` so a supplier-product pairing is defined once while permitting multiple suppliers to offer the same product.
2. **Membership Enforcement at Both Write Boundaries (`stock_snapshots` & `warehouse_receipts`):**
   - Both `stock_snapshots` and `warehouse_receipts` enforce `FOREIGN KEY (supplier_id, sku) REFERENCES supplier_products(supplier_id, sku)`. Placing this composite foreign key on both tables guarantees neither an unlinked snapshot nor an unlinked receipt can bypass membership rules.
3. **Source Message & Replay Traceability Keys:**
   - **Stock Snapshots:** `UNIQUE (supplier_id, source_message_id)` paired with `source_version` traces every declaration back to the exact supplier message and schema version.
   - **Warehouse Receipts:** `UNIQUE (supplier_id, external_receipt_ref)` prevents duplicate physical receipt processing under concurrent retries, while `UNIQUE (warehouse_id, source_message_id)` traces the WMS intake message.
4. **Snapshot-to-Receipt-to-Reconciliation Agreement:**
   - `warehouse_receipts` declares `UNIQUE (receipt_id, snapshot_id)` and `reconciliation_results` enforces `FOREIGN KEY (receipt_id, snapshot_id) REFERENCES warehouse_receipts(receipt_id, snapshot_id)` so a reconciliation outcome can never reference a different snapshot than its receipt.
5. **Single Authoritative Inventory Posting (`inventory_ledger_entries`):**
   - `inventory_ledger_entries` enforces `UNIQUE (receipt_id)` and `CHECK (quantity_delta > 0)`, guaranteeing each accepted warehouse receipt posts at most one authoritative inventory credit.
---
## 4. Concrete Schema Examples for Next Sprint Implementation
    -- 1. Master & Membership Tables
    CREATE TABLE suppliers (
      supplier_id   VARCHAR(64)  PRIMARY KEY,
      supplier_code VARCHAR(64)  NOT NULL UNIQUE,
      name          VARCHAR(160) NOT NULL,
      status        VARCHAR(24)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
      created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    );
    CREATE TABLE products (
      sku          VARCHAR(64)  PRIMARY KEY,
      name         VARCHAR(160) NOT NULL,
      default_unit VARCHAR(32)  NOT NULL,
      status       VARCHAR(24)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISCONTINUED')),
      created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    );
    CREATE TABLE supplier_products (
      membership_id VARCHAR(64) PRIMARY KEY,
      supplier_id   VARCHAR(64) NOT NULL REFERENCES suppliers(supplier_id) ON DELETE RESTRICT,
      sku           VARCHAR(64) NOT NULL REFERENCES products(sku) ON DELETE RESTRICT,
      status        VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_supplier_products_pair UNIQUE (supplier_id, sku)
    );
    -- 2. Informational Supplier Stock Snapshot
    CREATE TABLE stock_snapshots (
      snapshot_id       VARCHAR(64)  PRIMARY KEY,
      supplier_id       VARCHAR(64)  NOT NULL,
      sku               VARCHAR(64)  NOT NULL,
      source_message_id VARCHAR(128) NOT NULL,
      source_version    VARCHAR(64)  NOT NULL,
      warehouse_id      VARCHAR(64)  NOT NULL,
      unit              VARCHAR(32)  NOT NULL,
      reported_quantity INTEGER      NOT NULL CHECK (reported_quantity >= 0),
      submitted_at      TIMESTAMPTZ  NOT NULL,
      status            VARCHAR(24)  NOT NULL DEFAULT 'PENDING_RECEIPT' CHECK (status IN ('PENDING_RECEIPT', 'RECONCILED')),
      created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
      CONSTRAINT fk_snapshots_membership FOREIGN KEY (supplier_id, sku) REFERENCES supplier_products (supplier_id, sku),
      CONSTRAINT uq_snapshots_source_msg UNIQUE (supplier_id, source_message_id)
    );
    -- 3. Authoritative Warehouse Receipt
    CREATE TABLE warehouse_receipts (
      receipt_id           VARCHAR(64)  PRIMARY KEY,
      snapshot_id          VARCHAR(64)  NOT NULL REFERENCES stock_snapshots(snapshot_id),
      supplier_id          VARCHAR(64)  NOT NULL,
      sku                  VARCHAR(64)  NOT NULL,
      source_message_id    VARCHAR(128) NOT NULL,
      external_receipt_ref VARCHAR(128) NOT NULL,
      warehouse_id         VARCHAR(64)  NOT NULL,
      unit                 VARCHAR(32)  NOT NULL,
      received_quantity    INTEGER      NOT NULL CHECK (received_quantity >= 1),
      received_at          TIMESTAMPTZ  NOT NULL,
      created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
      CONSTRAINT fk_receipts_membership FOREIGN KEY (supplier_id, sku) REFERENCES supplier_products (supplier_id, sku),
      CONSTRAINT uq_receipts_id_snapshot UNIQUE (receipt_id, snapshot_id),
      CONSTRAINT uq_receipts_supplier_ext_ref UNIQUE (supplier_id, external_receipt_ref),
      CONSTRAINT uq_receipts_warehouse_msg UNIQUE (warehouse_id, source_message_id)
    );
    -- 4. Authoritative Inventory Ledger Effect (1:1 with Warehouse Receipt)
    CREATE TABLE inventory_ledger_entries (
      ledger_entry_id VARCHAR(64) PRIMARY KEY,
      receipt_id      VARCHAR(64) NOT NULL UNIQUE REFERENCES warehouse_receipts(receipt_id),
      warehouse_id    VARCHAR(64) NOT NULL,
      sku             VARCHAR(64) NOT NULL REFERENCES products(sku),
      unit            VARCHAR(32) NOT NULL,
      quantity_delta  INTEGER     NOT NULL CHECK (quantity_delta >= 1),
      posted_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    -- 5. Reconciliation Result
    CREATE TABLE reconciliation_results (
      reconciliation_id VARCHAR(64) PRIMARY KEY,
      receipt_id        VARCHAR(64) NOT NULL UNIQUE,
      snapshot_id       VARCHAR(64) NOT NULL,
      reported_quantity INTEGER     NOT NULL CHECK (reported_quantity >= 0),
      received_quantity INTEGER     NOT NULL CHECK (received_quantity >= 1),
      variance_quantity INTEGER     NOT NULL,
      status            VARCHAR(32) NOT NULL CHECK (status IN ('MATCHED', 'DISCREPANCY_SHORTAGE', 'DISCREPANCY_OVERAGE')),
      follow_up_status  VARCHAR(24) NOT NULL CHECK (follow_up_status IN ('NOT_REQUIRED', 'OPEN', 'IN_REVIEW', 'RESOLVED')),
      reconciled_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT fk_reconciliation_receipt_snapshot FOREIGN KEY (receipt_id, snapshot_id) REFERENCES warehouse_receipts (receipt_id, snapshot_id)
    );
---
## 5. End-to-End Fictional Shipment Trace
Tracing a shipment of Roma tomatoes from **Green Valley Produce** (`sup_gvp_001`) to **Northside Distribution Centre** (`wh_ndc_014`):
1. **Master & Membership Setup:**
   - `suppliers`: `supplier_id = "sup_gvp_001"` (`Green Valley Produce`, `ACTIVE`)
   - `products`: `sku = "sku_tomato_roma_crate"` (`Roma Tomatoes - Standard Crate`, `default_unit = "crates"`, `ACTIVE`)
   - `supplier_products`: `membership_id = "spm_gvp_tomato_01"` linking `("sup_gvp_001", "sku_tomato_roma_crate")` (`ACTIVE`).
2. **Supplier Snapshot Declared (`2026-12-09T06:30:00Z`):**
   - `stock_snapshots`: `snapshot_id = "snap_20261209_0042"`, `source_message_id = "msg_gvp_20261209_001"`, `source_version = "1.0"`, `reported_quantity = 240`, `status = "PENDING_RECEIPT"`.
   - **Inventory Effect:** `0` crates added to `wh_ndc_014` (`stock_snapshots` is informational only).
3. **Physical Dock Receipt Recorded (`2026-12-09T11:15:00Z`):**
   - `warehouse_receipts`: `receipt_id = "rcpt_20261209_0118"`, `snapshot_id = "snap_20261209_0042"`, `source_message_id = "msg_ndc_20261209_088"`, `external_receipt_ref = "ext_rcpt_20261209_088"`, `received_quantity = 210`.
   - **Authoritative Inventory Effect:** `inventory_ledger_entries` inserts `ledger_entry_id = "led_20261209_0118"` crediting **`+210` crates** of `sku_tomato_roma_crate` to `wh_ndc_014`.
4. **Reconciliation Computed (`2026-12-09T11:15:01Z`):**
   - `reconciliation_results`: `reconciliation_id = "rec_20261209_0089"`, `reported_quantity = 240`, `received_quantity = 210`, `variance_quantity = -30`, `status = "DISCREPANCY_SHORTAGE"`, `follow_up_status = "OPEN"`.
   - `stock_snapshots.status` transitions to `"RECONCILED"`, while authoritative warehouse stock at `wh_ndc_014` remains **`210` crates** (never `240` or `450`).
