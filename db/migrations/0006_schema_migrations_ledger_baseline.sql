-- Migration: 0006_schema_migrations_ledger_baseline.sql
-- Forward-only SQL definition of the schema_migrations ledger table.
-- Preserves the exact SHA-256 checksum of 0001_initial_schema.sql on existing databases
-- while ensuring the migration ledger DDL is explicitly codified in SQL migrations
-- alongside the runner's idempotent bootstrap check (ensureMigrationsTable).
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    VARCHAR(128) PRIMARY KEY,
  checksum   CHAR(64)     NOT NULL,
  applied_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);