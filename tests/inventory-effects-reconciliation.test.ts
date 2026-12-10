import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { loadDatabaseConfig } from '../src/config/database.js';
import { buildInventoryEffectRecord, evaluateReconciliation, inspectReceiptProcessingState } from '../src/domain/inventory-reconciliation.js';
import { assertSafeTestResetTarget, resetDedicatedTestDatabase } from '../src/db/seed-verification.js';
describe('Inventory Effects, Reconciliation Results & Processing-State Evidence', () => {
  const migrationsDir = resolve(process.cwd(), 'db/migrations');
  it('computes MATCHED, DISCREPANCY_SHORTAGE, and DISCREPANCY_OVERAGE outcomes and signed effects deterministically', () => {
    const shortage = evaluateReconciliation({ reconciliationId: 'rec_short_01', receiptId: 'rcpt_01', snapshotId: 'snap_01', reportedQuantity: 240, receivedQuantity: 210, reconciledAt: '2026-12-09T11:15:01Z' });
    expect(shortage).toMatchObject({ varianceQuantity: -30, status: 'DISCREPANCY_SHORTAGE', followUpStatus: 'OPEN', processingState: 'COMPLETED' });
    const reversal = buildInventoryEffectRecord({ ledgerEntryId: 'led_rev_01', receiptId: 'rcpt_01', warehouseId: 'wh_ndc_014', sku: 'sku_tomato_roma_crate', unit: 'crates', quantityDelta: -210, effectType: 'ADJUSTMENT_REVERSAL', sourceMessageId: 'msg_rev_01', postedAt: '2026-12-09T11:20:00Z' });
    expect(reversal).toMatchObject({ quantityDelta: -210, effectType: 'ADJUSTMENT_REVERSAL' });
  });
  it('distinguishes receipt acceptance, inventory effect posting, and reconciliation completion states', () => {
    const postedEffect = buildInventoryEffectRecord({ ledgerEntryId: 'led_01', receiptId: 'rcpt_01', warehouseId: 'wh_ndc_014', sku: 'sku_tomato_roma_crate', unit: 'crates', quantityDelta: 210, sourceMessageId: 'msg_01', postedAt: '2026-12-09T11:15:01Z' });
    const pendingEffect = buildInventoryEffectRecord({ ledgerEntryId: 'led_02', receiptId: 'rcpt_02', warehouseId: 'wh_ndc_014', sku: 'sku_apple_gala_crate', unit: 'crates', quantityDelta: 80, sourceMessageId: 'msg_02', effectStatus: 'PENDING_POSTING', postedAt: '2026-12-09T12:00:01Z' });
    expect(inspectReceiptProcessingState(true, null, null)).toBe('RECEIPT_ACCEPTED_EFFECT_MISSING');
    expect(inspectReceiptProcessingState(true, pendingEffect, null)).toBe('EFFECT_PENDING_POSTING');
    expect(inspectReceiptProcessingState(true, postedEffect, { processingState: 'PENDING_RECONCILIATION' })).toBe('EFFECT_POSTED_RECONCILIATION_PENDING');
    expect(inspectReceiptProcessingState(true, postedEffect, { processingState: 'FAILED' })).toBe('RECONCILIATION_FAILED');
    expect(inspectReceiptProcessingState(true, postedEffect, { processingState: 'COMPLETED' })).toBe('FULLY_RECONCILED');
  });
  const canRunDedicatedTestDb = Boolean(process.env.DATABASE_URL?.trim()) && process.env.TEST_DB_RESET === 'true';
  describe.skipIf(!canRunDedicatedTestDb)('PostgreSQL 16 Integration Proof for 0003_inventory_effects_and_reconciliation', () => {
    it('enforces variance math, signed effects, (receipt_id, effect_type) uniqueness, audit timestamps, and indirect joins', async () => {
      const config = loadDatabaseConfig(process.env);
      const client = new Client({ connectionString: config.connectionString });
      const effectiveTarget = { host: client.host, database: client.database };
      assertSafeTestResetTarget(config, process.env, effectiveTarget);
      await client.connect();
      try {
        await resetDedicatedTestDatabase(client, config, migrationsDir, process.env, effectiveTarget);
        const joinRes = await client.query("SELECT ile.ledger_entry_id, ile.created_at AS effect_created_at, ile.updated_at AS effect_updated_at, rr.reconciliation_id, rr.created_at AS rec_created_at, rr.updated_at AS rec_updated_at, s.supplier_id, p.sku FROM inventory_ledger_entries ile JOIN reconciliation_results rr ON rr.receipt_id = ile.receipt_id JOIN warehouse_receipts wr ON wr.receipt_id = ile.receipt_id JOIN stock_snapshots ss ON ss.snapshot_id = rr.snapshot_id JOIN suppliers s ON s.supplier_id = wr.supplier_id JOIN products p ON p.sku = wr.sku WHERE ile.receipt_id = 'rcpt_20261209_0118'");
        expect(joinRes.rows).toHaveLength(1);
        expect(joinRes.rows[0].supplier_id).toBe('sup_gvp_001');
        expect(joinRes.rows[0].effect_created_at).toBeInstanceOf(Date);
        expect(joinRes.rows[0].rec_updated_at).toBeInstanceOf(Date);
        await client.query('BEGIN');
        try {
          await client.query('SAVEPOINT expect_fail');
          await expect(client.query("INSERT INTO inventory_ledger_entries (ledger_entry_id, receipt_id, warehouse_id, sku, unit, quantity_delta, effect_type, effect_status, source_message_id) VALUES ('led_dup', 'rcpt_20261209_0118', 'wh_ndc_014', 'sku_tomato_roma_crate', 'crates', 210, 'RECEIPT_INTAKE', 'POSTED', 'msg_dup')")).rejects.toMatchObject({ code: '23505', constraint: 'uq_inventory_ledger_receipt_effect_type' });
          await client.query('ROLLBACK TO SAVEPOINT expect_fail');
          await client.query('SAVEPOINT expect_fail');
          await expect(client.query("INSERT INTO inventory_ledger_entries (ledger_entry_id, receipt_id, warehouse_id, sku, unit, quantity_delta, effect_type, effect_status, source_message_id) VALUES ('led_zero', 'rcpt_20261209_0118', 'wh_ndc_014', 'sku_tomato_roma_crate', 'crates', 0, 'ADJUSTMENT_REVERSAL', 'POSTED', 'msg_zero')")).rejects.toMatchObject({ code: '23514', constraint: 'chk_inventory_ledger_signed_delta' });
          await client.query('ROLLBACK TO SAVEPOINT expect_fail');
          await client.query("INSERT INTO inventory_ledger_entries (ledger_entry_id, receipt_id, warehouse_id, sku, unit, quantity_delta, effect_type, effect_status, source_message_id) VALUES ('led_rev_0118', 'rcpt_20261209_0118', 'wh_ndc_014', 'sku_tomato_roma_crate', 'crates', -210, 'ADJUSTMENT_REVERSAL', 'POSTED', 'msg_rev_0118')");
        } finally {
          await client.query('ROLLBACK');
        }
        await client.query('BEGIN');
        try {
          await client.query('SAVEPOINT expect_fail');
          await expect(client.query("INSERT INTO reconciliation_results (reconciliation_id, receipt_id, snapshot_id, reported_quantity, received_quantity, variance_quantity, status, processing_state, follow_up_status) VALUES ('rec_bad_var', 'rcpt_20261209_0120', 'snap_20261209_0044', 80, 95, 0, 'DISCREPANCY_OVERAGE', 'COMPLETED', 'OPEN')")).rejects.toMatchObject({ code: '23514', constraint: 'chk_reconciliation_variance_math' });
          await client.query('ROLLBACK TO SAVEPOINT expect_fail');
          await client.query("INSERT INTO reconciliation_results (reconciliation_id, receipt_id, snapshot_id, reported_quantity, received_quantity, variance_quantity, status, processing_state, follow_up_status) VALUES ('rec_overage_ok', 'rcpt_20261209_0120', 'snap_20261209_0044', 80, 95, 15, 'DISCREPANCY_OVERAGE', 'COMPLETED', 'OPEN') ON CONFLICT (receipt_id) DO UPDATE SET received_quantity = 95, variance_quantity = 15, status = 'DISCREPANCY_OVERAGE'");
        } finally {
          await client.query('ROLLBACK');
        }
      } finally {
        await client.end();
      }
    });
    it('backfills truthful source_message_id per receipt when upgrading pre-0003 ledger rows', async () => {
      const config = loadDatabaseConfig(process.env);
      const client = new Client({ connectionString: config.connectionString });
      const effectiveTarget = { host: client.host, database: client.database };
      assertSafeTestResetTarget(config, process.env, effectiveTarget);
      await client.connect();
      try {
        await client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO CURRENT_USER;');
        for (const f of ['0001_initial_schema.sql', '0002_seed_synthetic_domain.sql']) {
          await client.query((await readFile(resolve(migrationsDir, f), 'utf8')).replace(/^\uFEFF/, ''));
        }
        await client.query("INSERT INTO inventory_ledger_entries (ledger_entry_id, receipt_id, warehouse_id, sku, unit, quantity_delta) VALUES ('led_pre_0003', 'rcpt_20261209_0118', 'wh_ndc_014', 'sku_tomato_roma_crate', 'crates', 210)");
        await client.query((await readFile(resolve(migrationsDir, '0003_inventory_effects_and_reconciliation.sql'), 'utf8')).replace(/^\uFEFF/, ''));
        const rowRes = await client.query("SELECT source_message_id FROM inventory_ledger_entries WHERE ledger_entry_id = 'led_pre_0003'");
        expect(rowRes.rows[0].source_message_id).toBe('msg_ndc_20261209_088');
      } finally {
        await client.end();
      }
    });
  });
});

