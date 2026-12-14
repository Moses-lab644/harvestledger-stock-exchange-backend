-- Migration: 0008_snapshot_audit_and_constraints.sql
-- Forward-only migration extending stock_snapshots (defined in 0001_initial_schema.sql,
-- 0004_integrity_and_operational_indexes.sql, and 0007_warehouses_and_traceable_references.sql)
-- with the updated_at audit timestamp column, monotonic audit invariant, and catalog comments.
--
-- Complete stock_snapshots relational contract after 0001..0008:
--   snapshot_id       VARCHAR(64)  PRIMARY KEY
--   supplier_id       VARCHAR(64)  NOT NULL (FK -> supplier_products(supplier_id, sku) -> suppliers(supplier_id))
--   sku               VARCHAR(64)  NOT NULL (FK -> supplier_products(supplier_id, sku) -> products(sku))
--   source_message_id VARCHAR(128) NOT NULL (UNIQUE per supplier via uq_snapshots_source_msg (supplier_id, source_message_id))
--   source_version    VARCHAR(64)  NOT NULL
--   warehouse_id      VARCHAR(64)  NOT NULL (FK -> warehouses(warehouse_id) via fk_stock_snapshots_warehouse)
--   unit              VARCHAR(32)  NOT NULL
--   reported_quantity INTEGER      NOT NULL CHECK (reported_quantity >= 0) (chk_snapshots_reported_quantity_non_negative)
--   submitted_at      TIMESTAMPTZ  NOT NULL
--   status            VARCHAR(24)  NOT NULL DEFAULT 'PENDING_RECEIPT' CHECK (status IN ('PENDING_RECEIPT', 'RECONCILED'))
--   created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW() CHECK (created_at >= submitted_at)
--   updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW() CHECK (updated_at >= created_at)
--
-- Companion idempotency_records contract (0001_initial_schema.sql):
--   idempotency_key     VARCHAR(128) PRIMARY KEY
--   endpoint            VARCHAR(128) NOT NULL
--   request_fingerprint CHAR(64)     NOT NULL
--   response_status     INTEGER      NOT NULL
--   response_body       JSONB        NOT NULL
--   resource_id         VARCHAR(64)  NOT NULL
--   created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
ALTER TABLE stock_snapshots
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_snapshots_updated_after_created') THEN ALTER TABLE stock_snapshots ADD CONSTRAINT chk_snapshots_updated_after_created CHECK (updated_at >= created_at); END IF; END$$;
COMMENT ON TABLE stock_snapshots IS
  'Accepted supplier stock snapshots (0001/0004/0007/0008): enforces supplier-product membership FK (fk_snapshots_membership), warehouse FK (fk_stock_snapshots_warehouse), supplier-scoped message uniqueness (uq_snapshots_source_msg), non-negative reported_quantity, and created_at/updated_at audit timestamps.';
COMMENT ON COLUMN stock_snapshots.source_message_id IS
  'Supplier-scoped source message identifier; unique per supplier via uq_snapshots_source_msg (supplier_id, source_message_id) and returned on subsequent GET reads.';
COMMENT ON COLUMN stock_snapshots.reported_quantity IS
  'Non-negative reported integer stock quantity enforced at the database layer by CHECK (reported_quantity >= 0).';
COMMENT ON COLUMN stock_snapshots.updated_at IS
  'Audit timestamp recording last snapshot update; constrained by chk_snapshots_updated_after_created (updated_at >= created_at).';
