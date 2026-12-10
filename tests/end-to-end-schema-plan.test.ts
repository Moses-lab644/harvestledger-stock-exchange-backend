import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { loadDatabaseConfig } from '../src/config/database.js';
import { applyMigrations } from '../src/db/migrator.js';
import { assertSafeTestResetTarget, resetDedicatedTestDatabase } from '../src/db/seed-verification.js';
async function expectDbError(client: Client, sql: string, expected: Record<string, unknown>): Promise<void> {
  await client.query('BEGIN');
  try {
    await expect(client.query(sql)).rejects.toMatchObject(expected);
  } finally {
    await client.query('ROLLBACK');
  }
}
describe('End-to-End Schema Plan & PostgreSQL Migration Verification', () => {
  const migrationsDir = resolve(process.cwd(), 'db/migrations');
  const canRunDedicatedTestDb = Boolean(process.env.DATABASE_URL?.trim()) && process.env.TEST_DB_RESET === 'true';
  describe.skipIf(!canRunDedicatedTestDb)('PostgreSQL 16 Full Migration & Traceable Supply-Chain Proof', () => {
    it('provisions schema from scratch via applyMigrations, verifies idempotent re-run, and traces a complete supply-chain flow', async () => {
      const config = loadDatabaseConfig(process.env);
      const client = new Client({ connectionString: config.connectionString });
      const effectiveTarget = { host: client.host, database: client.database };
      assertSafeTestResetTarget(config, process.env, effectiveTarget);
      await client.connect();
      try {
        const firstRun = await resetDedicatedTestDatabase(client, config, migrationsDir, process.env, effectiveTarget);
        expect(firstRun.newlyApplied).toEqual([
          '0001_initial_schema',
          '0002_seed_synthetic_domain',
          '0003_inventory_effects_and_reconciliation',
          '0004_integrity_and_operational_indexes',
        ]);
        const secondRun = await applyMigrations(client, migrationsDir);
        expect(secondRun.newlyApplied).toEqual([]);
        await client.query('BEGIN');
        try {
          await client.query("INSERT INTO suppliers (supplier_id, supplier_code, name, status) VALUES ('sup_e2e_010', 'SUP-E2E-010', 'Highland Orchard Co', 'ACTIVE')");
          await client.query("INSERT INTO products (sku, name, default_unit, status) VALUES ('sku_pear_bartlett_box', 'Bartlett Pear Box 15kg', 'boxes', 'ACTIVE')");
          await client.query("INSERT INTO supplier_products (membership_id, supplier_id, sku, status) VALUES ('mem_e2e_010', 'sup_e2e_010', 'sku_pear_bartlett_box', 'ACTIVE')");
          await client.query("INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at, created_at, status) VALUES ('snap_e2e_010', 'sup_e2e_010', 'sku_pear_bartlett_box', 'msg_sup_e2e_010', '1.0', 'wh_ndc_014', 'boxes', 120, '2026-12-10T07:00:00Z', '2026-12-10T07:00:02Z', 'RECONCILED')");
          await client.query("INSERT INTO warehouse_receipts (receipt_id, snapshot_id, supplier_id, sku, source_message_id, external_receipt_ref, warehouse_id, unit, received_quantity, received_at, created_at) VALUES ('rcpt_e2e_010', 'snap_e2e_010', 'sup_e2e_010', 'sku_pear_bartlett_box', 'msg_wh_e2e_010', 'ext_wh_e2e_010', 'wh_ndc_014', 'boxes', 115, '2026-12-10T10:30:00Z', '2026-12-10T10:30:03Z')");
          await client.query("INSERT INTO inventory_ledger_entries (ledger_entry_id, receipt_id, warehouse_id, sku, unit, quantity_delta, effect_type, effect_status, source_message_id, posted_at) VALUES ('led_e2e_010', 'rcpt_e2e_010', 'wh_ndc_014', 'sku_pear_bartlett_box', 'boxes', 115, 'RECEIPT_INTAKE', 'POSTED', 'msg_wh_e2e_010', '2026-12-10T10:30:04Z')");
          await client.query("INSERT INTO reconciliation_results (reconciliation_id, receipt_id, snapshot_id, reported_quantity, received_quantity, variance_quantity, status, processing_state, follow_up_status, reconciled_at) VALUES ('rec_e2e_010', 'rcpt_e2e_010', 'snap_e2e_010', 120, 115, -5, 'DISCREPANCY_SHORTAGE', 'COMPLETED', 'OPEN', '2026-12-10T10:30:04Z')");
          const traceRes = await client.query(`
            SELECT s.supplier_code, p.sku, ss.reported_quantity, wr.received_quantity,
                   ile.quantity_delta, ile.effect_status, rr.variance_quantity, rr.status, rr.follow_up_status
            FROM reconciliation_results rr
            JOIN warehouse_receipts wr ON wr.receipt_id = rr.receipt_id
            JOIN stock_snapshots ss ON ss.snapshot_id = rr.snapshot_id
            JOIN inventory_ledger_entries ile ON ile.receipt_id = wr.receipt_id AND ile.effect_type = 'RECEIPT_INTAKE'
            JOIN supplier_products sp ON sp.supplier_id = wr.supplier_id AND sp.sku = wr.sku
            JOIN suppliers s ON s.supplier_id = sp.supplier_id
            JOIN products p ON p.sku = sp.sku
            WHERE rr.reconciliation_id = 'rec_e2e_010'
          `);
          expect(traceRes.rows).toEqual([{
            supplier_code: 'SUP-E2E-010',
            sku: 'sku_pear_bartlett_box',
            reported_quantity: 120,
            received_quantity: 115,
            quantity_delta: 115,
            effect_status: 'POSTED',
            variance_quantity: -5,
            status: 'DISCREPANCY_SHORTAGE',
            follow_up_status: 'OPEN',
          }]);
        } finally { await client.query('ROLLBACK'); }
      } finally { await client.end(); }
    });
    it('rejects broken references, invalid quantities/math, duplicate identities, and invalid processing states', async () => {
      const config = loadDatabaseConfig(process.env);
      const client = new Client({ connectionString: config.connectionString });
      const effectiveTarget = { host: client.host, database: client.database };
      assertSafeTestResetTarget(config, process.env, effectiveTarget);
      await client.connect();
      try {
        await resetDedicatedTestDatabase(client, config, migrationsDir, process.env, effectiveTarget);
        await expectDbError(client, "INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at, created_at) VALUES ('snap_bad_sup', 'sup_missing', 'sku_tomato_roma_crate', 'msg_bad_1', '1.0', 'wh_ndc_014', 'crates', 10, '2026-12-10T08:00:00Z', '2026-12-10T08:00:01Z')", { code: '23503' });
        await expectDbError(client, "INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at, created_at) VALUES ('snap_unlinked', 'sup_riv_003', 'sku_tomato_roma_crate', 'msg_bad_2', '1.0', 'wh_ndc_014', 'crates', 10, '2026-12-10T08:00:00Z', '2026-12-10T08:00:01Z')", { code: '23503', constraint: 'fk_snapshots_membership' });
        await expectDbError(client, "INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at, created_at) VALUES ('snap_neg_qty', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_bad_3', '1.0', 'wh_ndc_014', 'crates', -5, '2026-12-10T08:00:00Z', '2026-12-10T08:00:01Z')", { code: '23514' });
        await expectDbError(client, "INSERT INTO warehouse_receipts (receipt_id, snapshot_id, supplier_id, sku, source_message_id, external_receipt_ref, warehouse_id, unit, received_quantity, received_at) VALUES ('rcpt_zero_qty', 'snap_20261209_0042', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_bad_4', 'ext_bad_4', 'wh_ndc_014', 'crates', 0, '2026-12-10T09:00:00Z')", { code: '23514' });
        await expectDbError(client, "INSERT INTO reconciliation_results (reconciliation_id, receipt_id, snapshot_id, reported_quantity, received_quantity, variance_quantity, status, processing_state, follow_up_status) VALUES ('rec_bad_math', 'rcpt_20261209_0120', 'snap_20261209_0044', 80, 95, 10, 'DISCREPANCY_OVERAGE', 'COMPLETED', 'OPEN')", { code: '23514', constraint: 'chk_reconciliation_variance_math' });
        await expectDbError(client, "INSERT INTO warehouse_receipts (receipt_id, snapshot_id, supplier_id, sku, source_message_id, external_receipt_ref, warehouse_id, unit, received_quantity, received_at, created_at) VALUES ('rcpt_dup_global_msg', 'snap_20261209_0042', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_ndc_20261209_088', 'ext_unique_ref_99', 'wh_sdc_019', 'crates', 10, '2026-12-10T09:00:00Z', '2026-12-10T09:00:01Z')", { code: '23505', constraint: 'uq_receipts_source_message_id' });
        await expectDbError(client, "INSERT INTO inventory_ledger_entries (ledger_entry_id, receipt_id, warehouse_id, sku, unit, quantity_delta, effect_type, effect_status, source_message_id) VALUES ('led_dup_intake', 'rcpt_20261209_0118', 'wh_ndc_014', 'sku_tomato_roma_crate', 'crates', 210, 'RECEIPT_INTAKE', 'POSTED', 'msg_unique_led_99')", { code: '23505', constraint: 'uq_inventory_ledger_receipt_effect_type' });
        await expectDbError(client, "INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at, created_at, status) VALUES ('snap_bad_state', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_bad_5', '1.0', 'wh_ndc_014', 'crates', 10, '2026-12-10T08:00:00Z', '2026-12-10T08:00:01Z', 'UNKNOWN_STATE')", { code: '23514' });
        await expectDbError(client, "INSERT INTO inventory_ledger_entries (ledger_entry_id, receipt_id, warehouse_id, sku, unit, quantity_delta, effect_type, effect_status, source_message_id) VALUES ('led_bad_state', 'rcpt_20261209_0120', 'wh_ndc_014', 'sku_apple_gala_crate', 'crates', -80, 'ADJUSTMENT_REVERSAL', 'INVALID_STATUS', 'msg_bad_6')", { code: '23514' });
        await expectDbError(client, "INSERT INTO reconciliation_results (reconciliation_id, receipt_id, snapshot_id, reported_quantity, received_quantity, variance_quantity, status, processing_state, follow_up_status) VALUES ('rec_bad_state', 'rcpt_20261209_0120', 'snap_20261209_0044', 80, 80, 0, 'MATCHED', 'BOGUS_STATE', 'NOT_REQUIRED')", { code: '23514' });
      } finally { await client.end(); }
    });
  });
});



