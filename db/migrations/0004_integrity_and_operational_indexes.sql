-- Migration: 0004_integrity_and_operational_indexes.sql
-- Adds deliberate uniqueness constraints, quantity/timestamp checks, and targeted
-- indexes for source-message lookup, supplier-and-event-time queries, receipt
-- lookup, and unresolved reconciliation review.
ALTER TABLE warehouse_receipts
  ADD CONSTRAINT uq_receipts_source_message_id UNIQUE (source_message_id);
ALTER TABLE inventory_ledger_entries
  ADD CONSTRAINT uq_inventory_ledger_source_message_effect UNIQUE (source_message_id, effect_type);
ALTER TABLE suppliers
  ADD CONSTRAINT chk_suppliers_updated_after_created CHECK (updated_at >= created_at);
ALTER TABLE products
  ADD CONSTRAINT chk_products_updated_after_created CHECK (updated_at >= created_at);
ALTER TABLE supplier_products
  ADD CONSTRAINT chk_supplier_products_updated_after_created CHECK (updated_at >= created_at);
ALTER TABLE stock_snapshots
  ADD CONSTRAINT chk_snapshots_reported_quantity_non_negative CHECK (reported_quantity >= 0),
  ADD CONSTRAINT chk_snapshots_created_after_submitted CHECK (created_at >= submitted_at);
ALTER TABLE warehouse_receipts
  ADD CONSTRAINT chk_receipts_received_quantity_positive CHECK (received_quantity >= 1),
  ADD CONSTRAINT chk_receipts_created_after_received CHECK (created_at >= received_at);
ALTER TABLE inventory_ledger_entries
  ADD CONSTRAINT chk_inventory_ledger_updated_after_created CHECK (updated_at >= created_at);
ALTER TABLE reconciliation_results
  ADD CONSTRAINT chk_reconciliation_quantities_valid CHECK (
    reported_quantity >= 0 AND received_quantity >= 1
  ),
  ADD CONSTRAINT chk_reconciliation_updated_after_created CHECK (updated_at >= created_at);
CREATE INDEX IF NOT EXISTS idx_snapshots_source_message_id
  ON stock_snapshots (source_message_id);
CREATE INDEX IF NOT EXISTS idx_ledger_source_message_id
  ON inventory_ledger_entries (source_message_id);
CREATE INDEX IF NOT EXISTS idx_snapshots_supplier_submitted_at
  ON stock_snapshots (supplier_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_receipts_supplier_received_at
  ON warehouse_receipts (supplier_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_receipts_warehouse_received_at
  ON warehouse_receipts (warehouse_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_receipts_snapshot_id
  ON warehouse_receipts (snapshot_id);
CREATE INDEX IF NOT EXISTS idx_reconciliation_unresolved_review
  ON reconciliation_results (follow_up_status, created_at DESC)
  WHERE status <> 'MATCHED' AND follow_up_status IN ('OPEN', 'IN_REVIEW');