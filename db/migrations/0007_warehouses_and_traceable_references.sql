-- Migration: 0007_warehouses_and_traceable_references.sql
-- Models the warehouse reference table, links stock_snapshots and warehouse_receipts
-- to valid warehouses via foreign keys, and adds an operational lookup index.
CREATE TABLE IF NOT EXISTS warehouses (
  warehouse_id   VARCHAR(64)  PRIMARY KEY,
  warehouse_code VARCHAR(64)  NOT NULL UNIQUE,
  name           VARCHAR(160) NOT NULL,
  region_code    VARCHAR(32)  NOT NULL,
  status         VARCHAR(24)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_warehouses_nonblank CHECK (btrim(warehouse_id) <> '' AND btrim(warehouse_code) <> '' AND btrim(name) <> '' AND btrim(region_code) <> '')
);
INSERT INTO warehouses (warehouse_id, warehouse_code, name, region_code, status)
VALUES
  ('wh_ndc_014', 'NDC-NORTH-14', 'Northside Distribution Centre', 'NORTH-01', 'ACTIVE'),
  ('wh_sgc_021', 'SGC-SOUTH-21', 'Southgate Cold Storage', 'SOUTH-02', 'ACTIVE')
ON CONFLICT (warehouse_id) DO NOTHING;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_stock_snapshots_warehouse') THEN
    ALTER TABLE stock_snapshots
      ADD CONSTRAINT fk_stock_snapshots_warehouse
      FOREIGN KEY (warehouse_id) REFERENCES warehouses (warehouse_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_warehouse_receipts_warehouse') THEN
    ALTER TABLE warehouse_receipts
      ADD CONSTRAINT fk_warehouse_receipts_warehouse
      FOREIGN KEY (warehouse_id) REFERENCES warehouses (warehouse_id);
  END IF;
END$$;
-- Operational lookup index: resolves active warehouses by status and business warehouse_code
CREATE INDEX IF NOT EXISTS idx_warehouses_status_code
  ON warehouses (status, warehouse_code);
