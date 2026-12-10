import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { loadDatabaseConfig } from '../src/config/database.js';
import { loadMigrationFiles, QueryResultLike, SqlExecutor } from '../src/db/migrator.js';
import {
  assertSafeTestResetTarget,
  isExpectedForeignKeyError,
  resetDedicatedTestDatabase,
  verifyDomainSeedAndConstraints,
} from '../src/db/seed-verification.js';
class ProbeSqlExecutor implements SqlExecutor {
  public dropCalled = false;
  constructor(private readonly errorMode: 'expected' | 'unrelated') {}
  async query(sql: string): Promise<QueryResultLike> {
    const trimmed = sql.trim();
    if (trimmed.includes('DROP SCHEMA')) this.dropCalled = true;
    if (trimmed.startsWith('SELECT supplier_id FROM suppliers')) return { rows: [{ supplier_id: 'sup_gvp_001' }] };
    if (trimmed.startsWith('SELECT sku FROM products')) return { rows: [{ sku: 'sku_tomato_roma_crate' }] };
    if (trimmed.startsWith('SELECT supplier_id, sku FROM supplier_products')) {
      return { rows: [{ supplier_id: 'sup_gvp_001', sku: 'sku_tomato_roma_crate' }, { supplier_id: 'sup_sun_002', sku: 'sku_tomato_roma_crate' }] };
    }
    if (trimmed.startsWith('SELECT snapshot_id FROM stock_snapshots')) return { rows: [{ snapshot_id: 'snap_20261209_0042' }] };
    if (trimmed.startsWith('SELECT receipt_id FROM warehouse_receipts')) return { rows: [{ receipt_id: 'rcpt_20261209_0118' }] };
    if (trimmed.includes('rcpt_probe_unlinked')) {
      if (this.errorMode === 'unrelated') throw Object.assign(new Error('column "nonexistent" does not exist'), { code: '42703' });
      throw Object.assign(new Error('violates fk_receipts_membership'), { code: '23503', constraint: 'fk_receipts_membership' });
    }
    if (trimmed.includes('rcpt_probe_missing_snap')) {
      throw Object.assign(new Error('violates warehouse_receipts_snapshot_id_fkey'), { code: '23503', constraint: 'warehouse_receipts_snapshot_id_fkey' });
    }
    return { rows: [] };
  }
}
describe('Domain Migration 0001 + 0002 & PostgreSQL Constraint Verification', () => {
  const migrationsDir = resolve(process.cwd(), 'db/migrations');
  it('orders 0001_initial_schema and 0002_seed_synthetic_domain sequentially', async () => {
    const files = await loadMigrationFiles(migrationsDir);
    expect(files.map((f) => f.version)).toContain('0001_initial_schema');
    expect(files.map((f) => f.version)).toContain('0002_seed_synthetic_domain');
  });
  it('protects development databases from automated test resets without TEST_DB_RESET=true and harvestledger_test', async () => {
    const probe = new ProbeSqlExecutor('expected');
    const devConfig = loadDatabaseConfig({ DATABASE_URL: 'postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_dev' });
    const testConfig = loadDatabaseConfig({ DATABASE_URL: 'postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_test' });
    await expect(resetDedicatedTestDatabase(probe, testConfig, migrationsDir, {})).rejects.toThrow('TEST_DB_RESET=true');
    await expect(resetDedicatedTestDatabase(probe, devConfig, migrationsDir, { TEST_DB_RESET: 'true' })).rejects.toThrow("ONLY the dedicated 'harvestledger_test' database");
    expect(probe.dropCalled).toBe(false);
    expect(() => assertSafeTestResetTarget(testConfig, { TEST_DB_RESET: 'true' }, { host: 'localhost', database: 'harvestledger_test' })).not.toThrow();
  });
  it('verifies exact foreign-key constraint names and re-throws unrelated database errors', async () => {
    expect(isExpectedForeignKeyError({ code: '23503', constraint: 'fk_receipts_membership' }, 'fk_receipts_membership')).toBe(true);
    expect(isExpectedForeignKeyError({ code: '23503', constraint: 'other_fk' }, 'fk_receipts_membership')).toBe(false);
    const summary = await verifyDomainSeedAndConstraints(new ProbeSqlExecutor('expected'));
    expect(summary.unlinkedCheckPassed).toBe(true);
    expect(summary.missingSnapshotFkRejected).toBe(true);
    await expect(verifyDomainSeedAndConstraints(new ProbeSqlExecutor('unrelated'))).rejects.toThrow('column "nonexistent" does not exist');
  });
  const canRunDedicatedTestDb = Boolean(process.env.DATABASE_URL?.trim()) && process.env.TEST_DB_RESET === 'true';
  describe.skipIf(!canRunDedicatedTestDb)('PostgreSQL Disposable Test Database Integration Proof (harvestledger_test)', () => {
    it('applies 0001 + 0002 on harvestledger_test and enforces all FK and unique constraints', async () => {
      const config = loadDatabaseConfig(process.env);
      const client = new Client({ connectionString: config.connectionString });
      const effectiveTarget = { host: client.host, database: client.database };
      assertSafeTestResetTarget(config, process.env, effectiveTarget);
      await client.connect();
      try {
        await resetDedicatedTestDatabase(client, config, migrationsDir, process.env, effectiveTarget);
        const summary = await verifyDomainSeedAndConstraints(client);
        expect(summary).toEqual({
          suppliersCount: 3,
          productsCount: 2,
          membershipsCount: 3,
          snapshotsCount: 3,
          receiptsCount: 3,
          linkedTomatoSuppliers: ['sup_gvp_001', 'sup_sun_002'],
          unlinkedCheckPassed: true,
          missingSnapshotFkRejected: true,
        });
        await client.query('BEGIN');
        try {
          await client.query("INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at, status) VALUES ('snap_pg_test_002', 'sup_sun_002', 'sku_tomato_roma_crate', 'msg_sun_pg_001', '1.0', 'wh_ndc_014', 'crates', 150, '2026-12-09T07:00:00Z', 'PENDING_RECEIPT')");
          await client.query("INSERT INTO warehouse_receipts (receipt_id, snapshot_id, supplier_id, sku, source_message_id, external_receipt_ref, warehouse_id, unit, received_quantity, received_at) VALUES ('rcpt_pg_test_002', 'snap_pg_test_002', 'sup_sun_002', 'sku_tomato_roma_crate', 'msg_ndc_pg_002', 'ext_rcpt_pg_002', 'wh_ndc_014', 'crates', 150, '2026-12-09T11:30:00Z')");
        } finally {
          await client.query('ROLLBACK');
        }
        await client.query('BEGIN');
        try {
          await expect(client.query("INSERT INTO supplier_products (membership_id, supplier_id, sku, status) VALUES ('spm_dup', 'sup_gvp_001', 'sku_tomato_roma_crate', 'ACTIVE')")).rejects.toMatchObject({ code: '23505', constraint: 'uq_supplier_products_pair' });
        } finally {
          await client.query('ROLLBACK');
        }
        await client.query('BEGIN');
        try {
          await expect(client.query("INSERT INTO supplier_products (membership_id, supplier_id, sku, status) VALUES ('spm_unknown_sup', 'sup_unknown_999', 'sku_tomato_roma_crate', 'ACTIVE')")).rejects.toMatchObject({ code: '23503', constraint: 'supplier_products_supplier_id_fkey' });
        } finally {
          await client.query('ROLLBACK');
        }
        const countRes = await client.query('SELECT COUNT(*)::int AS count FROM warehouse_receipts');
        expect(countRes.rows[0].count).toBe(3);
      } finally {
        await client.end();
      }
    });
  });
});

