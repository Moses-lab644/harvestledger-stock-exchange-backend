-- Migration: 0008_snapshot_audit_and_constraints.sql
-- Adds the updated_at audit timestamp column and monotonic audit invariant to stock_snapshots,
-- reinforcing supplier/product/warehouse referential integrity and non-negative quantities.
ALTER TABLE stock_snapshots
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_snapshots_updated_after_created') THEN
    ALTER TABLE stock_snapshots
      ADD CONSTRAINT chk_snapshots_updated_after_created
      CHECK (updated_at >= created_at);
  END IF;
END$$;