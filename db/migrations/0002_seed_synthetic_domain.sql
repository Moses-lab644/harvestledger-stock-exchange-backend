-- Migration: 0002_seed_synthetic_domain.sql
-- Seeds linked and unlinked synthetic suppliers, products, memberships,
-- baseline stock snapshot, and warehouse receipt for contract and FK verification.
INSERT INTO suppliers (supplier_id, supplier_code, name, status)
VALUES
  ('sup_gvp_001', 'GVP-NORTH-01', 'Green Valley Produce', 'ACTIVE'),
  ('sup_sun_002', 'SUN-EAST-02', 'Sunrise Farms Cooperative', 'ACTIVE'),
  ('sup_riv_003', 'RIV-WEST-03', 'Riverbend Orchards', 'ACTIVE')
ON CONFLICT (supplier_id) DO NOTHING;
INSERT INTO products (sku, name, default_unit, status)
VALUES
  ('sku_tomato_roma_crate', 'Roma Tomatoes - Standard Crate', 'crates', 'ACTIVE'),
  ('sku_apple_gala_crate', 'Gala Apples - Standard Crate', 'crates', 'ACTIVE')
ON CONFLICT (sku) DO NOTHING;
-- Linked memberships:
--   sup_gvp_001 + sku_tomato_roma_crate (linked)
--   sup_sun_002 + sku_tomato_roma_crate (linked: second supplier selling same product)
--   sup_riv_003 + sku_apple_gala_crate  (linked to apples; deliberately UNLINKED from sku_tomato_roma_crate)
INSERT INTO supplier_products (membership_id, supplier_id, sku, status)
VALUES
  ('spm_gvp_tomato_01', 'sup_gvp_001', 'sku_tomato_roma_crate', 'ACTIVE'),
  ('spm_sun_tomato_02', 'sup_sun_002', 'sku_tomato_roma_crate', 'ACTIVE'),
  ('spm_riv_apple_03', 'sup_riv_003', 'sku_apple_gala_crate', 'ACTIVE')
ON CONFLICT (supplier_id, sku) DO NOTHING;
INSERT INTO stock_snapshots (
  snapshot_id, supplier_id, sku, source_message_id, source_version,
  warehouse_id, unit, reported_quantity, submitted_at, status
)
VALUES (
  'snap_20261209_0042', 'sup_gvp_001', 'sku_tomato_roma_crate',
  'msg_gvp_20261209_001', '1.0', 'wh_ndc_014', 'crates', 240,
  '2026-12-09T06:30:00Z', 'RECONCILED'
)
ON CONFLICT (supplier_id, source_message_id) DO NOTHING;
INSERT INTO warehouse_receipts (
  receipt_id, snapshot_id, supplier_id, sku, source_message_id,
  external_receipt_ref, warehouse_id, unit, received_quantity, received_at
)
VALUES (
  'rcpt_20261209_0118', 'snap_20261209_0042', 'sup_gvp_001', 'sku_tomato_roma_crate',
  'msg_ndc_20261209_088', 'ext_rcpt_20261209_088', 'wh_ndc_014', 'crates', 210,
  '2026-12-09T11:15:00Z'
)
ON CONFLICT (supplier_id, external_receipt_ref) DO NOTHING;
