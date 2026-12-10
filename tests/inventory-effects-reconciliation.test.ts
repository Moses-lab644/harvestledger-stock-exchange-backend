import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { loadDatabaseConfig } from '../src/config/database.js';
import {
  buildInventoryEffectRecord,
  evaluateReconciliation,
  inspectReceiptProcessingState,
} from '../src/domain/inventory-reconciliation.js';
import {
  assertSafeTestResetTarget,
  resetDedicatedTestDatabase,
} from '../src/db/seed-verification.js';
describe('Inventory Effects, Reconciliation Results & Processing-State Evidence', () => {
  const migrationsDir = resolve(process.cwd(), 'db/migrations');
  it('computes MATCHED, DISCREPANCY_SHORTAGE, and DISCREPANCY_OVERAGE outcomes deterministically', () => {
    const shortage = evaluateReconciliation({
      reconciliationId: 'rec_short_01',
      receiptId: 'rcpt_01',
      snapshotId: 'snap_01',
      reportedQuantity: 240,
      receivedQuantity: 210,
      reconciledAt: '2026-12-09T11:15:01Z',
    });
    expect(shortage).toMatchObject({
      varianceQuantity: -30,
      status: 'DISCREPANCY_SHORTAGE',
      followUpStatus: 'OPEN',
      processingState: 'COMPLETED',
    });
    const matched = evaluateReconciliation({
      reconciliationId: 'rec_match_01',
      receiptId: 'rcpt_02',
      snapshotId: 'snap_02',
      reportedQuantity: 150,
      receivedQuantity: 150,
      reconciledAt: '2026-12-09T11:30:01Z',
    });
    expect(matched).toMatchObject({
      varianceQuantity: 0,
      status: 'MATCHED',
      followUpStatus: 'NOT_REQUIRED',
    });
    const overage = evaluateReconciliation({
      reconciliationId: 'rec_over_01',
      receiptId: 'rcpt_03',
      snapshotId: 'snap_03',
      reportedQuantity: 100,
      receivedQuantity: 112,
      reconciledAt: '2026-12-09T11:45:01Z',
    });
    expect(overage).toMatchObject({
      varianceQuantity: 12,
      status: 'DISCREPANCY_OVERAGE',
      followUpStatus: 'OPEN',
    });
  });
  it('distinguishes receipt acceptance, inventory effect posting, and reconciliation completion states', () => {
    const postedEffect = buildInventoryEffectRecord({
      ledgerEntryId: 'led_01',
      receiptId: 'rcpt_01',
      warehouseId: 'wh_ndc_014',
      sku: 'sku_tomato_roma_crate',
      unit: 'crates',
      receivedQuantity: 210,
      sourceMessageId: 'msg_01',
      postedAt: '2026-12-09T11:15:01Z',
    });
    const pendingEffect = buildInventoryEffectRecord({
      ledgerEntryId: 'led_02',
      receiptId: 'rcpt_02',
      warehouseId: 'wh_ndc_014',
      sku: 'sku_apple_gala_crate',
      unit: 'crates',
      receivedQuantity: 80,
      sourceMessageId: 'msg_02',
      effectStatus: 'PENDING_POSTING',
      postedAt: '2026-12-09T12:00:01Z',
    });
    expect(inspectReceiptProcessingState(true, null, null)).toBe('RECEIPT_ACCEPTED_EFFECT_MISSING');
    expect(inspectReceiptProcessingState(true, pendingEffect, null)).toBe('EFFECT_PENDING_POSTING');
    expect(inspectReceiptProcessingState(true, postedEffect, { processingState: 'PENDING_RECONCILIATION' })).toBe('EFFECT_POSTED_RECONCILIATION_PENDING');
    expect(inspectReceiptProcessingState(true, postedEffect, { processingState: 'FAILED' })).toBe('RECONCILIATION_FAILED');
    expect(inspectReceiptProcessingState(true, postedEffect, { processingState: 'COMPLETED' })).toBe('FULLY_RECONCILED');
  });
  const canRunDedicatedTestDb = Boolean(process.env.DATABASE_URL?.trim()) && process.env.TEST_DB_RESET === 'true';
  describe.skipIf(!canRunDedicatedTestDb)('PostgreSQL 16 Integration Proof for 0003_inventory_effects_and_reconciliation', () => {
    it('applies 0001..0003 on harvestledger_test, persists separate effects & reconciliations, and enforces constraints', async () => {
      const config = loadDatabaseConfig(process.env);
      const client = new Client({ connectionString: config.connectionString });
      const effectiveTarget = { host: client.host, database: client.database };
      assertSafeTestResetTarget(config, process.env, effectiveTarget);
      await client.connect();
      try {
        const applied = await resetDedicatedTestDatabase(client, config, migrationsDir, process.env, effectiveTarget);
        expect(applied.newlyApplied).toEqual(['0001_initial_schema', '0002_seed_synthetic_domain', '0003_inventory_effects_and_reconciliation']);
        const effectsRes = await client.query('SELECT ledger_entry_id, receipt_id, quantity_delta, effect_type, effect_status FROM inventory_ledger_entries ORDER BY ledger_entry_id ASC');
        expect(effectsRes.rows).toHaveLength(3);
        expect(effectsRes.rows[0]).toMatchObject({ ledger_entry_id: 'led_20261209_0118', quantity_delta: 210, effect_status: 'POSTED' });
        expect(effectsRes.rows[2]).toMatchObject({ ledger_entry_id: 'led_20261209_0120', quantity_delta: 80, effect_status: 'PENDING_POSTING' });
        const recRes = await client.query('SELECT reconciliation_id, variance_quantity, status, processing_state, follow_up_status FROM reconciliation_results ORDER BY reconciliation_id ASC');
        expect(recRes.rows).toHaveLength(3);
        expect(recRes.rows[0]).toMatchObject({ reconciliation_id: 'rec_20261209_0089', variance_quantity: -30, status: 'DISCREPANCY_SHORTAGE', processing_state: 'COMPLETED', follow_up_status: 'OPEN' });
        expect(recRes.rows[1]).toMatchObject({ reconciliation_id: 'rec_20261209_0090', variance_quantity: 0, status: 'MATCHED', processing_state: 'COMPLETED', follow_up_status: 'NOT_REQUIRED' });
        expect(recRes.rows[2]).toMatchObject({ reconciliation_id: 'rec_20261209_0091', processing_state: 'PENDING_RECONCILIATION', follow_up_status: 'OPEN' });
        await client.query('BEGIN');
        try {
          await expect(
            client.query("INSERT INTO inventory_ledger_entries (ledger_entry_id, receipt_id, warehouse_id, sku, unit, quantity_delta, effect_type, effect_status, source_message_id) VALUES ('led_dup_01', 'rcpt_20261209_0118', 'wh_ndc_014', 'sku_tomato_roma_crate', 'crates', 210, 'RECEIPT_INTAKE', 'POSTED', 'msg_dup_01')")
          ).rejects.toMatchObject({ code: '23505' });
        } finally {
          await client.query('ROLLBACK');
        }
      } finally {
        await client.end();
      }
    });
  });
});
