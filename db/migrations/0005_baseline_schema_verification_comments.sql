-- Migration: 0005_baseline_schema_verification_comments.sql
-- Forward-only schema documentation migration preserving immutable history for 0001_initial_schema.sql.
-- Attaches PostgreSQL catalog comments documenting primary keys, unique business identifiers,
-- audit timestamps, and the schema_migrations ledger contract.
COMMENT ON TABLE suppliers IS
  'Supplier master table (0001_initial_schema): primary key supplier_id, unique business identifier supplier_code, and created_at/updated_at audit timestamps.';
COMMENT ON COLUMN suppliers.supplier_code IS
  'Unique business identifier for an onboarded agricultural supplier.';
COMMENT ON TABLE products IS
  'Product catalog table (0001_initial_schema): primary key & unique business identifier sku, default_unit, and created_at/updated_at audit timestamps.';
COMMENT ON TABLE schema_migrations IS
  'Forward-only migration ledger recording applied migration version, SHA-256 checksum, and applied_at timestamp.';