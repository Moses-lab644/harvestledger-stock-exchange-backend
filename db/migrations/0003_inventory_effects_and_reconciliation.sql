-- Migration: 0003_inventory_effects_and_reconciliation.sql
-- Adds signed inventory effects, (receipt_id, effect_type) uniqueness boundary,
-- variance arithmetic check, audit timestamps (created_at, updated_at), and
-- processing-state evidence across inventory_ledger_entries and reconciliation_results.
-- 1. Evolve inventory_ledger_entries for signed effects, truthful source backfill, audit timestamps, and (receipt_id, effect_type) uniqueness
ALTER TABLE inventory_ledger_entries
  DROP CONSTRAINT IF EXISTS inventory_ledger_entries_quantity_delta_check,
  DROP CONSTRAINT IF EXISTS inventory_ledger_entries_receipt_id_key;
ALTER TABLE inventory_ledger_entries
  ADD COLUMN IF NOT EXISTS effect_type VARCHAR(32) NOT NULL DEFAULT 'RECEIPT_INTAKE'
    CHECK (effect_type IN ('RECEIPT_INTAKE', 'ADJUSTMENT_REVERSAL')),
  ADD COLUMN IF NOT EXISTS effect_status VARCHAR(24) NOT NULL DEFAULT 'POSTED'
    CHECK (effect_status IN ('PENDING_POSTING', 'POSTED', 'REVERSED')),
  ADD COLUMN IF NOT EXISTS source_message_id VARCHAR(128),
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
-- Backfill source_message_id truthfully from each ledger entry's linked warehouse receipt
UPDATE inventory_ledger_entries AS ile
SET source_message_id = wr.source_message_id
FROM warehouse_receipts AS wr
WHERE ile.receipt_id = wr.receipt_id
  AND ile.source_message_id IS NULL;
ALTER TABLE inventory_ledger_entries
  ALTER COLUMN source_message_id SET NOT NULL;
ALTER TABLE inventory_ledger_entries
  ADD CONSTRAINT chk_inventory_ledger_signed_delta CHECK (
    quantity_delta <> 0 AND (
      (effect_type = 'RECEIPT_INTAKE' AND quantity_delta > 0) OR
      (effect_type = 'ADJUSTMENT_REVERSAL' AND quantity_delta < 0)
    )
  ),
  ADD CONSTRAINT uq_inventory_ledger_receipt_effect_type UNIQUE (receipt_id, effect_type);
-- 2. Evolve reconciliation_results with variance math check, processing state, and audit timestamps
ALTER TABLE reconciliation_results
  ADD COLUMN IF NOT EXISTS processing_state VARCHAR(32) NOT NULL DEFAULT 'COMPLETED'
    CHECK (processing_state IN ('PENDING_RECONCILIATION', 'COMPLETED', 'FAILED')),
  ADD COLUMN IF NOT EXISTS failure_reason TEXT,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE reconciliation_results
  ADD CONSTRAINT chk_reconciliation_variance_math CHECK (
    variance_quantity = received_quantity - reported_quantity
  );
-- 3. Seed baseline discrepancy shortage (rcpt_20261209_0118: 240 reported vs 210 received -> -30)
INSERT INTO inventory_ledger_entries (
  ledger_entry_id, receipt_id, warehouse_id, sku, unit,
  quantity_delta, effect_type, effect_status, source_message_id, posted_at, created_at, updated_at
)
VALUES (
  'led_20261209_0118', 'rcpt_20261209_0118', 'wh_ndc_014', 'sku_tomato_roma_crate', 'crates',
  210, 'RECEIPT_INTAKE', 'POSTED', 'msg_ndc_20261209_088',
  '2026-12-09T11:15:01Z', '2026-12-09T11:15:01Z', '2026-12-09T11:15:01Z'
)
ON CONFLICT (receipt_id, effect_type) DO NOTHING;
INSERT INTO reconciliation_results (
  reconciliation_id, receipt_id, snapshot_id, reported_quantity, received_quantity,
  variance_quantity, status, processing_state, follow_up_status, reconciled_at, created_at, updated_at
)
VALUES (
  'rec_20261209_0089', 'rcpt_20261209_0118', 'snap_20261209_0042', 240, 210,
  -30, 'DISCREPANCY_SHORTAGE', 'COMPLETED', 'OPEN',
  '2026-12-09T11:15:01Z', '2026-12-09T11:15:01Z', '2026-12-09T11:15:01Z'
)
ON CONFLICT (receipt_id) DO NOTHING;
-- 4. Seed MATCHED shipment (sup_sun_002: 150 reported vs 150 received -> 0)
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
  quantity_delta, effect_type, effect_status, source_message_id, posted_at, created_at, updated_at
)
VALUES (
  'led_20261209_0119', 'rcpt_20261209_0119', 'wh_ndc_014', 'sku_tomato_roma_crate', 'crates',
  150, 'RECEIPT_INTAKE', 'POSTED', 'msg_ndc_20261209_089',
  '2026-12-09T11:30:01Z', '2026-12-09T11:30:01Z', '2026-12-09T11:30:01Z'
)
ON CONFLICT (receipt_id, effect_type) DO NOTHING;
INSERT INTO reconciliation_results (
  reconciliation_id, receipt_id, snapshot_id, reported_quantity, received_quantity,
  variance_quantity, status, processing_state, follow_up_status, reconciled_at, created_at, updated_at
)
VALUES (
  'rec_20261209_0090', 'rcpt_20261209_0119', 'snap_20261209_0043', 150, 150,
  0, 'MATCHED', 'COMPLETED', 'NOT_REQUIRED',
  '2026-12-09T11:30:01Z', '2026-12-09T11:30:01Z', '2026-12-09T11:30:01Z'
)
ON CONFLICT (receipt_id) DO NOTHING;
-- 5. Seed incomplete / pending-processing example (rcpt_20261209_0120)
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
  quantity_delta, effect_type, effect_status, source_message_id, posted_at, created_at, updated_at
)
VALUES (
  'led_20261209_0120', 'rcpt_20261209_0120', 'wh_ndc_014', 'sku_apple_gala_crate', 'crates',
  80, 'RECEIPT_INTAKE', 'PENDING_POSTING', 'msg_ndc_20261209_090',
  '2026-12-09T12:00:01Z', '2026-12-09T12:00:01Z', '2026-12-09T12:00:01Z'
)
ON CONFLICT (receipt_id, effect_type) DO NOTHING;
INSERT INTO reconciliation_results (
  reconciliation_id, receipt_id, snapshot_id, reported_quantity, received_quantity,
  variance_quantity, status, processing_state, follow_up_status, reconciled_at, created_at, updated_at
)
VALUES (
  'rec_20261209_0091', 'rcpt_20261209_0120', 'snap_20261209_0044', 80, 80,
  0, 'MATCHED', 'PENDING_RECONCILIATION', 'OPEN',
  '2026-12-09T12:00:01Z', '2026-12-09T12:00:01Z', '2026-12-09T12:00:01Z'
)
ON CONFLICT (receipt_id) DO NOTHING;