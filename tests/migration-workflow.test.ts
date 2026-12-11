import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadMigrationFiles } from '../src/db/migrator.js';
describe('Forward-Only SQL Migration Workflow & Initial Schema Baseline', () => {
  it('orders forward-only SQL migrations sequentially from 0001_initial_schema through 0005', async () => {
    const migrations = await loadMigrationFiles(resolve(process.cwd(), 'db/migrations'));
    expect(migrations.map((m) => m.version)).toEqual([
      '0001_initial_schema',
      '0002_seed_synthetic_domain',
      '0003_inventory_effects_and_reconciliation',
      '0004_integrity_and_operational_indexes',
      '0005_baseline_schema_verification_comments',
      '0006_schema_migrations_ledger_baseline',
    ]);
  });
  it('defines suppliers and products in 0001_initial_schema.sql with primary keys, unique business identifiers, and audit timestamps', () => {
    const initialSql = readFileSync(
      resolve(process.cwd(), 'db/migrations/0001_initial_schema.sql'),
      'utf8',
    );
    expect(initialSql).toContain('CREATE TABLE IF NOT EXISTS schema_migrations');
    expect(initialSql).toContain('CREATE TABLE IF NOT EXISTS suppliers');
    expect(initialSql).toMatch(/supplier_id\s+VARCHAR\(64\)\s+PRIMARY KEY/);
    expect(initialSql).toMatch(/supplier_code\s+VARCHAR\(64\)\s+NOT NULL UNIQUE/);
    expect(initialSql).toMatch(/created_at\s+TIMESTAMPTZ\s+NOT NULL DEFAULT NOW\(\)/);
    expect(initialSql).toMatch(/updated_at\s+TIMESTAMPTZ\s+NOT NULL DEFAULT NOW\(\)/);
    expect(initialSql).toContain('CREATE TABLE IF NOT EXISTS products');
    expect(initialSql).toMatch(/sku\s+VARCHAR\(64\)\s+PRIMARY KEY/);
    expect(initialSql).toMatch(/default_unit\s+VARCHAR\(32\)\s+NOT NULL/);
  });
});