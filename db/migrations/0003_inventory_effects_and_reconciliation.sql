-- Migration: 0003_inventory_effects_and_reconciliation.sql
-- Adds explicit processing-state evidence to inventory_ledger_entries (inventory effects)
-- and reconciliation_results, and seeds matched, discrepancy, and pending-processing examples.
ALTER TABLE inventory_ledger_entries
  ADD COLUMN IF NOT EXISTS effect_type VARCHAR(32) NOT NULL DEFAULT 'RECEIPT_INTAKE'
    CHECK (effect_type IN ('RECEIPT_INTAKE', 'ADJUSTMENT_REVERSAL')),
  ADD COLUMN IF NOT EXISTS effect_status VARCHAR(24) NOT NULL DEFAULT 'POSTED'
    CHECK (effect_status IN ('PENDING_POSTING', 'POSTED', 'REVERSED')),
  ADD COLUMN IF NOT EXISTS source_message_id VARCHAR(128);
UPDATE inventory_ledger_entries
SET source_message_id = 'msg_ndc_20261209_088'
WHERE source_message_id IS NULL;
ALTER TABLE inventory_ledger_entries
  ALTER COLUMN source_message_id SET NOT NULL;
ALTER TABLE reconciliation_results
  ADD COLUMN IF NOT EXISTS processing_state VARCHAR(32) NOT NULL DEFAULT 'COMPLETED'
    CHECK (processing_state IN ('PENDING_RECONCILIATION', 'COMPLETED', 'FAILED')),
  ADD COLUMN IF NOT EXISTS failure_reason TEXT;
INSERT INTO inventory_ledger_entries (
  ledger_entry_id, receipt_id, warehouse_id, sku, unit,
  quantity_delta, effect_type, effect_status, source_message_id, posted_at
)
VALUES (
  'led_20261209_0118', 'rcpt_20261209_0118', 'wh_ndc_014', 'sku_tomato_roma_crate', 'crates',
  210, 'RECEIPT_INTAKE', 'POSTED', 'msg_ndc_20261209_088', '2026-12-09T11:15:01Z'
)
ON CONFLICT (receipt_id) DO NOTHING;
INSERT INTO reconciliation_results (
  reconciliation_id, receipt_id, snapshot_id, reported_quantity, received_quantity,
  variance_quantity, status, processing_state, follow_up_status, reconciled_at
)
VALUES (
  'rec_20261209_0089', 'rcpt_20261209_0118', 'snap_20261209_0042', 240, 210,
  -30, 'DISCREPANCY_SHORTAGE', 'COMPLETED', 'OPEN', '2026-12-09T11:15:01Z'
)
ON CONFLICT (receipt_id) DO NOTHING;
INSERT INTO stock_snapshots (
  snapshot_id, supplier_id, sku, source_message_id, source_version,
  warehouse_id, unit, reported_quantity, submitted_at, status
)
VALUES (
  'snap_20261209_0043', 'sup_sun_002', 'sku_tomato_roma_crate',
  'msg_sun_20261209_001', '1.0', 'wh_ndc_014', 'crates', 150,
  '2026-12-09T07:00:00Z', 'RECONCILED'
)
ON CONFLICT (supplier_id, source_message_id) DO NOTHING;
INSERT INTO warehouse_receipts (
  receipt_id, snapshot_id, supplier_id, sku, source_message_id,
  external_receipt_ref, warehouse_id, unit, received_quantity, received_at
)
VALUES (
  'rcpt_20261209_0119', 'snap_20261209_0043', 'sup_sun_002', 'sku_tomato_roma_crate',
  'msg_ndc_20261209_089', 'ext_rcpt_20261209_089', 'wh_ndc_014', 'crates', 150,
  '2026-12-09T11:30:00Z'
)
ON CONFLICT (supplier_id, external_receipt_ref) DO NOTHING;
INSERT INTO inventory_ledger_entries (
  ledger_entry_id, receipt_id, warehouse_id, sku, unit,
  quantity_delta, effect_type, effect_status, source_message_id, posted_at
)
VALUES (
  'led_20261209_0119', 'rcpt_20261209_0119', 'wh_ndc_014', 'sku_tomato_roma_crate', 'crates',
  150, 'RECEIPT_INTAKE', 'POSTED', 'msg_ndc_20261209_089', '2026-12-09T11:30:01Z'
)
ON CONFLICT (receipt_id) DO NOTHING;
INSERT INTO reconciliation_results (
  reconciliation_id, receipt_id, snapshot_id, reported_quantity, received_quantity,
  variance_quantity, status, processing_state, follow_up_status, reconciled_at
)
VALUES (
  'rec_20261209_0090', 'rcpt_20261209_0119', 'snap_20261209_0043', 150, 150,
  0, 'MATCHED', 'COMPLETED', 'NOT_REQUIRED', '2026-12-09T11:30:01Z'
)
ON CONFLICT (receipt_id) DO NOTHING;
INSERT INTO stock_snapshots (
  snapshot_id, supplier_id, sku, source_message_id, source_version,
  warehouse_id, unit, reported_quantity, submitted_at, status
)
VALUES (
  'snap_20261209_0044', 'sup_riv_003', 'sku_apple_gala_crate',
  'msg_riv_20261209_001', '1.0', 'wh_ndc_014', 'crates', 80,
  '2026-12-09T08:00:00Z', 'PENDING_RECEIPT'
)
ON CONFLICT (supplier_id, source_message_id) DO NOTHING;
INSERT INTO warehouse_receipts (
  receipt_id, snapshot_id, supplier_id, sku, source_message_id,
  external_receipt_ref, warehouse_id, unit, received_quantity, received_at
)
VALUES (
  'rcpt_20261209_0120', 'snap_20261209_0044', 'sup_riv_003', 'sku_apple_gala_crate',
  'msg_ndc_20261209_090', 'ext_rcpt_20261209_090', 'wh_ndc_014', 'crates', 80,
  '2026-12-09T12:00:00Z'
)
ON CONFLICT (supplier_id, external_receipt_ref) DO NOTHING;
INSERT INTO inventory_ledger_entries (
  ledger_entry_id, receipt_id, warehouse_id, sku, unit,
  quantity_delta, effect_type, effect_status, source_message_id, posted_at
)
VALUES (
  'led_20261209_0120', 'rcpt_20261209_0120', 'wh_ndc_014', 'sku_apple_gala_crate', 'crates',
  80, 'RECEIPT_INTAKE', 'PENDING_POSTING', 'msg_ndc_20261209_090', '2026-12-09T12:00:01Z'
)
ON CONFLICT (receipt_id) DO NOTHING;
INSERT INTO reconciliation_results (
  reconciliation_id, receipt_id, snapshot_id, reported_quantity, received_quantity,
  variance_quantity, status, processing_state, follow_up_status, reconciled_at
)
VALUES (
  'rec_20261209_0091', 'rcpt_20261209_0120', 'snap_20261209_0044', 80, 80,
  0, 'MATCHED', 'PENDING_RECONCILIATION', 'OPEN', '2026-12-09T12:00:01Z'
)
ON CONFLICT (receipt_id) DO NOTHING;