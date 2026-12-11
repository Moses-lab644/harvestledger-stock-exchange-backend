import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  applyMigrations,
  computeChecksum,
  loadMigrationFiles,
  SqlExecutor,
} from '../src/db/migrator.js';
describe('Forward-Only SQL Migration Workflow & Initial Schema Baseline', () => {
  it('orders forward-only SQL migrations sequentially from 0001_initial_schema through 0006', async () => {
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
  it('defines schema_migrations, suppliers, and products in 0001_initial_schema.sql with primary keys, unique business identifiers, and audit timestamps', () => {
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
  it('permits only the exact approved 0001 legacy-to-ledger transition and rejects any unexpected 0001 edit', async () => {
    const legacy0001Checksum =
      '661f6a5b72c05f37e910fcb0adee86ba60ea450c943f4c0c3506decdf5aa58d5';
    const initialSql = readFileSync(
      resolve(process.cwd(), 'db/migrations/0001_initial_schema.sql'),
      'utf8',
    );
    const makeExecutor = (): SqlExecutor => ({
      async query(sql: string) {
        if (sql.includes('SELECT version, checksum FROM schema_migrations')) {
          return {
            rows: [{ version: '0001_initial_schema', checksum: legacy0001Checksum }],
          };
        }
        return { rows: [] };
      },
    });
    const tempDir = mkdtempSync(join(tmpdir(), 'hl-mig-compat-'));
    try {
      // 1. Approved current 0001_initial_schema.sql succeeds without re-applying 0001
      writeFileSync(join(tempDir, '0001_initial_schema.sql'), initialSql, 'utf8');
      const okRes = await applyMigrations(makeExecutor(), tempDir);
      expect(okRes).toEqual({
        newlyApplied: [],
        alreadyApplied: ['0001_initial_schema'],
      });
      // 2. Unexpected edit to 0001_initial_schema.sql is rejected even when old checksum was recorded
      const tamperedSql = `${initialSql}\n-- unauthorized edit\n`;
      expect(computeChecksum(tamperedSql)).not.toBe(computeChecksum(initialSql));
      writeFileSync(join(tempDir, '0001_initial_schema.sql'), tamperedSql, 'utf8');
      await expect(applyMigrations(makeExecutor(), tempDir)).rejects.toThrow(
        /Checksum mismatch for already-applied migration '0001_initial_schema'/,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});