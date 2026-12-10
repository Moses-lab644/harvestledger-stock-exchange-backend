import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import { loadDatabaseConfig } from '../src/config/database.js';
import {
  assertSafeTestResetTarget,
  resetDedicatedTestDatabase,
} from '../src/db/seed-verification.js';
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
  describe.skipIf(!canRunDedicatedTestDb)('PostgreSQL 16 Production Migration Command & Traceable Supply-Chain Proof', () => {
    it('executes the production db:migrate command from an empty schema, verifies idempotent re-run, and verifies every link in the trace', async () => {
      const config = loadDatabaseConfig(process.env);
      const client = new Client({ connectionString: config.connectionString });
      const effectiveTarget = { host: client.host, database: client.database };
      assertSafeTestResetTarget(config, process.env, effectiveTarget);
      await client.connect();
      try {
        // Start from a completely empty schema on the dedicated test database
        await client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO CURRENT_USER;');
        // Exercise the production migration command (`npm run db:migrate` -> `tsx src/db/migrate.ts up`)
        const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
        const firstMigrateOut = execFileSync(npmCmd, ['run', 'db:migrate'], {
          cwd: process.cwd(),
          env: { ...process.env, DATABASE_URL: config.connectionString },
          encoding: 'utf8',
          shell: process.platform === 'win32',
        });
        expect(firstMigrateOut).toContain('0004_integrity_and_operational_indexes');
        const appliedRows = await client.query('SELECT version FROM schema_migrations ORDER BY version ASC');
        expect(appliedRows.rows.map((r) => r.version)).toEqual([
          '0001_initial_schema',
          '0002_seed_synthetic_domain',
          '0003_inventory_effects_and_reconciliation',
          '0004_integrity_and_operational_indexes',
        ]);
        // Re-running the production migration command is idempotent
        const secondMigrateOut = execFileSync(npmCmd, ['run', 'db:migrate'], {
          cwd: process.cwd(),
          env: { ...process.env, DATABASE_URL: config.connectionString },
          encoding: 'utf8',
          shell: process.platform === 'win32',
        });
        expect(secondMigrateOut).toMatch(/0|none|up to date|already applied/i);
        // Traceable end-to-end synthetic scenario verifying every relationship link directly
        await client.query('BEGIN');
        try {
          await client.query("INSERT INTO suppliers (supplier_id, supplier_code, name, status) VALUES ('sup_e2e_010', 'SUP-E2E-010', 'Highland Orchard Co', 'ACTIVE')");
          await client.query("INSERT INTO products (sku, name, default_unit, status) VALUES ('sku_pear_bartlett_box', 'Bartlett Pear Box 15kg', 'boxes', 'ACTIVE')");
          await client.query("INSERT INTO supplier_products (membership_id, supplier_id, sku, status) VALUES ('mem_e2e_010', 'sup_e2e_010', 'sku_pear_bartlett_box', 'ACTIVE')");
          await client.query("INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at, created_at, status) VALUES ('snap_e2e_010', 'sup_e2e_010', 'sku_pear_bartlett_box', 'msg_sup_e2e_010', '1.0', 'wh_ndc_014', 'boxes', 120, '2026-12-10T07:00:00Z', '2026-12-10T07:00:02Z', 'RECONCILED')");
          await client.query("INSERT INTO warehouse_receipts (receipt_id, snapshot_id, supplier_id, sku, source_message_id, external_receipt_ref, warehouse_id, unit, received_quantity, received_at, created_at) VALUES ('rcpt_e2e_010', 'snap_e2e_010', 'sup_e2e_010', 'sku_pear_bartlett_box', 'msg_wh_e2e_010', 'ext_wh_e2e_010', 'wh_ndc_014', 'boxes', 115, '2026-12-10T10:30:00Z', '2026-12-10T10:30:03Z')");
          await client.query("INSERT INTO inventory_ledger_entries (ledger_entry_id, receipt_id, warehouse_id, sku, unit, quantity_delta, effect_type, effect_status, source_message_id, posted_at) VALUES ('led_e2e_010', 'rcpt_e2e_010', 'wh_ndc_014', 'sku_pear_bartlett_box', 'boxes', 115, 'RECEIPT_INTAKE', 'POSTED', 'msg_wh_e2e_010', '2026-12-10T10:30:04Z')");
          await client.query("INSERT INTO reconciliation_results (reconciliation_id, receipt_id, snapshot_id, reported_quantity, received_quantity, variance_quantity, status, processing_state, follow_up_status, reconciled_at) VALUES ('rec_e2e_010', 'rcpt_e2e_010', 'snap_e2e_010', 120, 115, -5, 'DISCREPANCY_SHORTAGE', 'COMPLETED', 'OPEN', '2026-12-10T10:30:04Z')");
          // Join every link directly: receipt -> snapshot, snapshot -> supplier_products -> supplier & product, receipt -> supplier & product, ledger -> receipt, reconciliation -> receipt & snapshot
          const traceRes = await client.query(`
            SELECT
              wr.snapshot_id AS receipt_snapshot_id,
              ss.snapshot_id AS snapshot_id,
              ss.supplier_id AS snapshot_supplier_id,
              ss.sku AS snapshot_sku,
              wr.supplier_id AS receipt_supplier_id,
              wr.sku AS receipt_sku,
              s.supplier_id AS supplier_id,
              s.supplier_code,
              p.sku AS product_sku,
              ss.reported_quantity,
              wr.received_quantity,
              ile.quantity_delta,
              ile.effect_status,
              rr.variance_quantity,
              rr.status,
              rr.follow_up_status
            FROM warehouse_receipts wr
            JOIN stock_snapshots ss
              ON ss.snapshot_id = wr.snapshot_id
             AND ss.supplier_id = wr.supplier_id
             AND ss.sku = wr.sku
            JOIN supplier_products sp
              ON sp.supplier_id = ss.supplier_id
             AND sp.sku = ss.sku
            JOIN suppliers s
              ON s.supplier_id = sp.supplier_id
            JOIN products p
              ON p.sku = sp.sku
            JOIN inventory_ledger_entries ile
              ON ile.receipt_id = wr.receipt_id
             AND ile.sku = wr.sku
             AND ile.warehouse_id = wr.warehouse_id
             AND ile.effect_type = 'RECEIPT_INTAKE'
            JOIN reconciliation_results rr
              ON rr.receipt_id = wr.receipt_id
             AND rr.snapshot_id = ss.snapshot_id
            WHERE wr.receipt_id = 'rcpt_e2e_010'
          `);
          expect(traceRes.rows).toEqual([{
            receipt_snapshot_id: 'snap_e2e_010',
            snapshot_id: 'snap_e2e_010',
            snapshot_supplier_id: 'sup_e2e_010',
            snapshot_sku: 'sku_pear_bartlett_box',
            receipt_supplier_id: 'sup_e2e_010',
            receipt_sku: 'sku_pear_bartlett_box',
            supplier_id: 'sup_e2e_010',
            supplier_code: 'SUP-E2E-010',
            product_sku: 'sku_pear_bartlett_box',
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
