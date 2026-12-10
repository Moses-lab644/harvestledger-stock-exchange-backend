import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { loadDatabaseConfig } from '../src/config/database.js';
import { loadMigrationFiles } from '../src/db/migrator.js';
import { assertSafeTestResetTarget, resetDedicatedTestDatabase } from '../src/db/seed-verification.js';

function collectPlanNodes(node: Record<string, unknown>, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  out.push(node);
  if (Array.isArray(node.Plans)) {
    for (const child of node.Plans) {
      if (child && typeof child === 'object') collectPlanNodes(child as Record<string, unknown>, out);
    }
  }
  return out;
}

describe('Operational Query Tuning, Integrity Constraints & Fault Diagnosis (0004)', () => {
  const migrationsDir = resolve(process.cwd(), 'db/migrations');

  it('includes 0004_integrity_and_operational_indexes in ascending migration sequence', async () => {
    const files = await loadMigrationFiles(migrationsDir);
    expect(files.map((f) => f.version)).toEqual([
      '0001_initial_schema',
      '0002_seed_synthetic_domain',
      '0003_inventory_effects_and_reconciliation',
      '0004_integrity_and_operational_indexes',
    ]);
  });

  const canRunDedicatedTestDb = Boolean(process.env.DATABASE_URL?.trim()) && process.env.TEST_DB_RESET === 'true';

  describe.skipIf(!canRunDedicatedTestDb)('PostgreSQL 16 Fault Reproduction & Query Plan Verification', () => {
    it('reproduces pre-0004 cross-warehouse duplicate source_message_id acceptance and proves post-0004 rejection + nonblank checks', async () => {
      const config = loadDatabaseConfig(process.env);
      const client = new Client({ connectionString: config.connectionString });
      const effectiveTarget = { host: client.host, database: client.database };
      assertSafeTestResetTarget(config, process.env, effectiveTarget);
      await client.connect();
      try {
        await client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO CURRENT_USER;');
        for (const f of ['0001_initial_schema.sql', '0002_seed_synthetic_domain.sql', '0003_inventory_effects_and_reconciliation.sql']) {
          await client.query((await readFile(resolve(migrationsDir, f), 'utf8')).replace(/^\uFEFF/, ''));
        }
        await client.query('BEGIN');
        try {
          await client.query("INSERT INTO warehouse_receipts (receipt_id, snapshot_id, supplier_id, sku, source_message_id, external_receipt_ref, warehouse_id, unit, received_quantity, received_at) VALUES ('rcpt_fault_dup_msg', 'snap_20261209_0042', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_ndc_20261209_088', 'ext_rcpt_retry_999', 'wh_sdc_019', 'crates', 210, '2026-12-09T11:16:00Z')");
          const dupCount = await client.query("SELECT COUNT(*)::int AS cnt FROM warehouse_receipts WHERE source_message_id = 'msg_ndc_20261209_088'");
          expect(dupCount.rows[0].cnt).toBe(2);
        } finally { await client.query('ROLLBACK'); }
        await client.query((await readFile(resolve(migrationsDir, '0004_integrity_and_operational_indexes.sql'), 'utf8')).replace(/^\uFEFF/, ''));
        await client.query('BEGIN');
        try {
          await expect(client.query("INSERT INTO warehouse_receipts (receipt_id, snapshot_id, supplier_id, sku, source_message_id, external_receipt_ref, warehouse_id, unit, received_quantity, received_at) VALUES ('rcpt_blocked_dup_msg', 'snap_20261209_0042', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_ndc_20261209_088', 'ext_rcpt_retry_999', 'wh_sdc_019', 'crates', 210, '2026-12-09T11:16:00Z')")).rejects.toMatchObject({ code: '23505', constraint: 'uq_receipts_source_message_id' });
          await expect(client.query("INSERT INTO suppliers (supplier_id, name, status) VALUES ('   ', 'Blank Supplier', 'ACTIVE')")).rejects.toMatchObject({ code: '23514', constraint: 'chk_suppliers_nonblank_ids' });
          await expect(client.query("INSERT INTO products (sku, name, default_unit, status) VALUES ('', 'Blank SKU', 'crates', 'ACTIVE')")).rejects.toMatchObject({ code: '23514', constraint: 'chk_products_nonblank_ids' });
          await expect(client.query("INSERT INTO warehouse_receipts (receipt_id, snapshot_id, supplier_id, sku, source_message_id, external_receipt_ref, warehouse_id, unit, received_quantity, received_at) VALUES ('rcpt_blank_msg', 'snap_20261209_0042', 'sup_gvp_001', 'sku_tomato_roma_crate', '   ', 'ext_blank_01', 'wh_ndc_014', 'crates', 10, '2026-12-09T12:00:00Z')")).rejects.toMatchObject({ code: '23514', constraint: 'chk_receipts_nonblank_ids' });
          await expect(client.query("INSERT INTO warehouse_receipts (receipt_id, snapshot_id, supplier_id, sku, source_message_id, external_receipt_ref, warehouse_id, unit, received_quantity, received_at, created_at) VALUES ('rcpt_bad_ts', 'snap_20261209_0042', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_unique_ts_01', 'ext_unique_ts_01', 'wh_ndc_014', 'crates', 50, '2026-12-09T12:00:00Z', '2026-12-09T11:00:00Z')")).rejects.toMatchObject({ code: '23514', constraint: 'chk_receipts_created_after_received' });
          await client.query("INSERT INTO warehouse_receipts (receipt_id, snapshot_id, supplier_id, sku, source_message_id, external_receipt_ref, warehouse_id, unit, received_quantity, received_at, created_at) VALUES ('rcpt_valid_04', 'snap_20261209_0042', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_valid_04', 'ext_valid_04', 'wh_ndc_014', 'crates', 25, '2026-12-09T12:00:00Z', '2026-12-09T12:00:05Z')");
        } finally { await client.query('ROLLBACK'); }
      } finally { await client.end(); }
    });

    it('uses targeted operational indexes under representative synthetic volume (2,500 rows)', async () => {
      const config = loadDatabaseConfig(process.env);
      const client = new Client({ connectionString: config.connectionString });
      const effectiveTarget = { host: client.host, database: client.database };
      assertSafeTestResetTarget(config, process.env, effectiveTarget);
      await client.connect();
          await client.query("INSERT INTO warehouse_receipts (receipt_id, snapshot_id, supplier_id, sku, source_message_id, external_receipt_ref, warehouse_id, unit, received_quantity, received_at, created_at) VALUES ('rcpt_valid_04', 'snap_20261209_0042', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_valid_04', 'ext_valid_04', 'wh_ndc_014', 'crates', 25, '2026-12-09T12:00:00Z', '2026-12-09T12:00:05Z')");
        } finally { await client.query('ROLLBACK'); }
      } finally { await client.end(); }
    });

    it('uses targeted operational indexes under representative synthetic volume (2,500 rows)', async () => {
      const config = loadDatabaseConfig(process.env);
      const client = new Client({ connectionString: config.connectionString });
      const effectiveTarget = { host: client.host, database: client.database };
      assertSafeTestResetTarget(config, process.env, effectiveTarget);
      await client.connect();
      try {
        await resetDedicatedTestDatabase(client, config, migrationsDir, process.env, effectiveTarget);
        await client.query("INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at, created_at, status) SELECT 'snap_bulk_' || g, CASE WHEN g % 25 = 0 THEN 'sup_gvp_001' ELSE 'sup_sun_002' END, 'sku_tomato_roma_crate', 'msg_snap_bulk_' || g, '1.0', 'wh_ndc_014', 'crates', 200, TIMESTAMPTZ '2026-11-01T00:00:00Z' + (g || ' minutes')::interval, TIMESTAMPTZ '2026-11-01T00:00:05Z' + (g || ' minutes')::interval, 'RECONCILED' FROM generate_series(1, 2500) AS g");
        await client.query("INSERT INTO warehouse_receipts (receipt_id, snapshot_id, supplier_id, sku, source_message_id, external_receipt_ref, warehouse_id, unit, received_quantity, received_at, created_at) SELECT 'rcpt_bulk_' || g, 'snap_bulk_' || g, CASE WHEN g % 25 = 0 THEN 'sup_gvp_001' ELSE 'sup_sun_002' END, 'sku_tomato_roma_crate', 'msg_rcpt_bulk_' || g, 'ext_rcpt_bulk_' || g, 'wh_ndc_014', 'crates', CASE WHEN g % 100 = 0 THEN 190 ELSE 200 END, TIMESTAMPTZ '2026-11-01T01:00:00Z' + (g || ' minutes')::interval, TIMESTAMPTZ '2026-11-01T01:00:05Z' + (g || ' minutes')::interval FROM generate_series(1, 2500) AS g");
        await client.query("INSERT INTO reconciliation_results (reconciliation_id, receipt_id, snapshot_id, reported_quantity, received_quantity, variance_quantity, status, processing_state, follow_up_status) SELECT 'rec_bulk_' || g, 'rcpt_bulk_' || g, 'snap_bulk_' || g, 200, CASE WHEN g % 100 = 0 THEN 190 ELSE 200 END, CASE WHEN g % 100 = 0 THEN -10 ELSE 0 END, CASE WHEN g % 100 = 0 THEN 'DISCREPANCY_SHORTAGE' ELSE 'MATCHED' END, 'COMPLETED', CASE WHEN g % 100 = 0 THEN 'OPEN' ELSE 'NOT_REQUIRED' END FROM generate_series(1, 2500) AS g");
        await client.query('ANALYZE stock_snapshots; ANALYZE warehouse_receipts; ANALYZE reconciliation_results;');
        const supplierExplain = await client.query("EXPLAIN (FORMAT JSON) SELECT receipt_id, received_quantity, received_at FROM warehouse_receipts WHERE supplier_id = 'sup_gvp_001' AND received_at >= TIMESTAMPTZ '2026-11-02T00:00:00Z' AND received_at < TIMESTAMPTZ '2026-11-02T06:00:00Z' ORDER BY received_at DESC");
        expect(collectPlanNodes(supplierExplain.rows[0]['QUERY PLAN'][0].Plan).some((n) => n['Index Name'] === 'idx_receipts_supplier_received_at')).toBe(true);
        const msgExplain = await client.query("EXPLAIN (FORMAT JSON) SELECT receipt_id, snapshot_id FROM warehouse_receipts WHERE source_message_id = 'msg_rcpt_bulk_1500'");
        expect(collectPlanNodes(msgExplain.rows[0]['QUERY PLAN'][0].Plan).some((n) => n['Index Name'] === 'uq_receipts_source_message_id')).toBe(true);
        const unresolvedExplain = await client.query("EXPLAIN (FORMAT JSON) SELECT reconciliation_id, receipt_id, variance_quantity FROM reconciliation_results WHERE status <> 'MATCHED' AND follow_up_status IN ('OPEN', 'IN_REVIEW') ORDER BY created_at DESC");
        expect(collectPlanNodes(unresolvedExplain.rows[0]['QUERY PLAN'][0].Plan).some((n) => n['Index Name'] === 'idx_reconciliation_unresolved_review')).toBe(true);
      } finally { await client.end(); }
    });
  });
});
