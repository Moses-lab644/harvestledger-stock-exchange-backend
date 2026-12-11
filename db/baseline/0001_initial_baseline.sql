-- Initial SQL Baseline: db/baseline/0001_initial_baseline.sql
-- Defines the migration ledger (schema_migrations) alongside the initial domain baseline
-- (suppliers, products, memberships, snapshots, receipts, ledger, reconciliation, idempotency)
-- while keeping db/migrations/0001_initial_schema.sql immutable for existing databases.
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    VARCHAR(128) PRIMARY KEY,
  checksum   CHAR(64)     NOT NULL,
  applied_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Migration: 0001_initial_schema.sql
-- Establishes the core HarvestLedger Supplier Stock Exchange tables and constraints.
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
CREATE TABLE IF NOT EXISTS supplier_products (
  membership_id VARCHAR(64) PRIMARY KEY,
  supplier_id   VARCHAR(64) NOT NULL REFERENCES suppliers(supplier_id) ON DELETE RESTRICT,
  sku           VARCHAR(64) NOT NULL REFERENCES products(sku) ON DELETE RESTRICT,
  status        VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_supplier_products_pair UNIQUE (supplier_id, sku)
);
CREATE TABLE IF NOT EXISTS stock_snapshots (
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
CREATE TABLE IF NOT EXISTS warehouse_receipts (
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
CREATE TABLE IF NOT EXISTS inventory_ledger_entries (
  ledger_entry_id VARCHAR(64) PRIMARY KEY,
  receipt_id      VARCHAR(64) NOT NULL UNIQUE REFERENCES warehouse_receipts(receipt_id),
  warehouse_id    VARCHAR(64) NOT NULL,
  sku             VARCHAR(64) NOT NULL REFERENCES products(sku),
  unit            VARCHAR(32) NOT NULL,
  quantity_delta  INTEGER     NOT NULL CHECK (quantity_delta >= 1),
  posted_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS reconciliation_results (
  reconciliation_id VARCHAR(64) PRIMARY KEY,
  receipt_id        VARCHAR(64) NOT NULL UNIQUE,
  snapshot_id       VARCHAR(64) NOT NULL,
  reported_quantity INTEGER     NOT NULL CHECK (reported_quantity >= 0),
  received_quantity INTEGER     NOT NULL CHECK (received_quantity >= 1),
  variance_quantity INTEGER     NOT NULL,
  status            VARCHAR(32) NOT NULL CHECK (status IN ('MATCHED', 'DISCREPANCY_SHORTAGE', 'DISCREPANCY_OVERAGE')),
  follow_up_status  VARCHAR(24) NOT NULL CHECK (follow_up_status IN ('NOT_REQUIRED', 'OPEN', 'IN_REVIEW', 'RESOLVED')),
  resolved_by       VARCHAR(64),
  resolution_notes  TEXT,
  resolved_at       TIMESTAMPTZ,
  reconciled_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_reconciliation_receipt_snapshot FOREIGN KEY (receipt_id, snapshot_id) REFERENCES warehouse_receipts (receipt_id, snapshot_id)
);
CREATE TABLE IF NOT EXISTS idempotency_records (
  idempotency_key     VARCHAR(128) PRIMARY KEY,
  endpoint            VARCHAR(128) NOT NULL,
  request_fingerprint CHAR(64)     NOT NULL,
  response_status     INTEGER      NOT NULL,
  response_body       JSONB        NOT NULL,
  resource_id         VARCHAR(64)  NOT NULL,
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
