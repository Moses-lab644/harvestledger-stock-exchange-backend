import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import {
  applyMigrations,
  loadMigrationFiles,
  QueryResultLike,
  SqlExecutor,
} from '../src/db/migrator.js';
import { verifyDomainSeedAndConstraints } from '../src/db/seed-verification.js';
class RelationalDomainHarness implements SqlExecutor {
  public suppliers = new Map<string, { supplier_id: string; supplier_code: string; name: string; status: string }>();
  public products = new Map<string, { sku: string; name: string; default_unit: string; status: string }>();
  public supplierProducts = new Map<string, { membership_id: string; supplier_id: string; sku: string; status: string }>();
  public stockSnapshots = new Map<string, Record<string, unknown>>();
  public warehouseReceipts = new Map<string, Record<string, unknown>>();
  public schemaMigrations = new Map<string, string>();
  async query(sql: string, params: unknown[] = []): Promise<QueryResultLike> {
    const trimmed = sql.trim();
    if (
      trimmed === 'BEGIN' ||
      trimmed === 'COMMIT' ||
      trimmed === 'ROLLBACK' ||
      trimmed.startsWith('CREATE TABLE IF NOT EXISTS')
    ) {
      return { rows: [] };
    }
    if (trimmed.startsWith('SELECT version, checksum FROM schema_migrations')) {
      return {
        rows: [...this.schemaMigrations.entries()].map(([version, checksum]) => ({
          version,
          checksum,
        })),
      };
    }
    if (trimmed.startsWith('INSERT INTO schema_migrations')) {
      this.schemaMigrations.set(String(params[0]), String(params[1]));
      return { rows: [] };
    }
    if (trimmed.includes('-- Migration: 0002_seed_synthetic_domain.sql')) {
      this.insertSupplier('sup_gvp_001', 'GVP-NORTH-01', 'Green Valley Produce', 'ACTIVE');
      this.insertSupplier('sup_sun_002', 'SUN-EAST-02', 'Sunrise Farms Cooperative', 'ACTIVE');
      this.insertSupplier('sup_riv_003', 'RIV-WEST-03', 'Riverbend Orchards', 'ACTIVE');
      this.insertProduct('sku_tomato_roma_crate', 'Roma Tomatoes - Standard Crate', 'crates', 'ACTIVE');
      this.insertProduct('sku_apple_gala_crate', 'Gala Apples - Standard Crate', 'crates', 'ACTIVE');
      this.insertMembership('spm_gvp_tomato_01', 'sup_gvp_001', 'sku_tomato_roma_crate', 'ACTIVE');
      this.insertMembership('spm_sun_tomato_02', 'sup_sun_002', 'sku_tomato_roma_crate', 'ACTIVE');
      this.insertMembership('spm_riv_apple_03', 'sup_riv_003', 'sku_apple_gala_crate', 'ACTIVE');
      this.insertSnapshot({
        snapshot_id: 'snap_20261209_0042',
        supplier_id: 'sup_gvp_001',
        sku: 'sku_tomato_roma_crate',
        source_message_id: 'msg_gvp_20261209_001',
        source_version: '1.0',
        warehouse_id: 'wh_ndc_014',
        unit: 'crates',
        reported_quantity: 240,
        submitted_at: '2026-12-09T06:30:00Z',
        status: 'RECONCILED',
      });
      this.insertReceipt({
        receipt_id: 'rcpt_20261209_0118',
        snapshot_id: 'snap_20261209_0042',
        supplier_id: 'sup_gvp_001',
        sku: 'sku_tomato_roma_crate',
        source_message_id: 'msg_ndc_20261209_088',
        external_receipt_ref: 'ext_rcpt_20261209_088',
        warehouse_id: 'wh_ndc_014',
        unit: 'crates',
        received_quantity: 210,
        received_at: '2026-12-09T11:15:00Z',
      });
      return { rows: [] };
    }
    if (trimmed.startsWith('SELECT supplier_id FROM suppliers')) {
      return { rows: [...this.suppliers.values()] };
    }
    if (trimmed.startsWith('SELECT sku FROM products')) {
      return { rows: [...this.products.values()] };
    }
    if (trimmed.startsWith('SELECT supplier_id, sku FROM supplier_products')) {
      return { rows: [...this.supplierProducts.values()] };
    }
    if (trimmed.startsWith('SELECT snapshot_id FROM stock_snapshots')) {
      return { rows: [...this.stockSnapshots.values()] };
    }
    if (trimmed.startsWith('SELECT receipt_id FROM warehouse_receipts')) {
      return { rows: [...this.warehouseReceipts.values()] };
    }
    if (trimmed.startsWith('INSERT INTO warehouse_receipts')) {
      const tupleMatch = /\)\s*VALUES\s*\(([\s\S]+)\)/i.exec(trimmed);
      if (!tupleMatch) {
        throw new Error('Malformed INSERT INTO warehouse_receipts');
      }
      const tokens = tupleMatch[1].split(',').map((t) => t.trim().replace(/^'|'$/g, ''));
      this.insertReceipt({
        receipt_id: tokens[0],
        snapshot_id: tokens[1],
        supplier_id: tokens[2],
        sku: tokens[3],
        source_message_id: tokens[4],
        external_receipt_ref: tokens[5],
        warehouse_id: tokens[6],
        unit: tokens[7],
        received_quantity: Number(tokens[8]),
        received_at: tokens[9],
      });
      return { rows: [] };
    }
    return { rows: [] };
  }
  insertSupplier(supplier_id: string, supplier_code: string, name: string, status: string) {
    if (this.suppliers.has(supplier_id)) {
      throw new Error('duplicate key value violates unique constraint "suppliers_pkey"');
    }
    this.suppliers.set(supplier_id, { supplier_id, supplier_code, name, status });
  }
  insertProduct(sku: string, name: string, default_unit: string, status: string) {
    if (this.products.has(sku)) {
      throw new Error('duplicate key value violates unique constraint "products_pkey"');
    }
    this.products.set(sku, { sku, name, default_unit, status });
  }
  insertMembership(membership_id: string, supplier_id: string, sku: string, status: string) {
    if (!this.suppliers.has(supplier_id)) {
      throw new Error('violates foreign key constraint "supplier_products_supplier_id_fkey"');
    }
    if (!this.products.has(sku)) {
      throw new Error('violates foreign key constraint "supplier_products_sku_fkey"');
    }
    const pairKey = `${supplier_id}::${sku}`;
    if (this.supplierProducts.has(pairKey)) {
      throw new Error('duplicate key value violates unique constraint "uq_supplier_products_pair"');
    }
    this.supplierProducts.set(pairKey, { membership_id, supplier_id, sku, status });
  }
  insertSnapshot(row: Record<string, unknown>) {
    const pairKey = `${row.supplier_id}::${row.sku}`;
    if (!this.supplierProducts.has(pairKey)) {
      throw new Error('violates foreign key constraint "fk_snapshots_membership"');
    }
    this.stockSnapshots.set(String(row.snapshot_id), row);
  }
  insertReceipt(row: Record<string, unknown>) {
    if (!this.stockSnapshots.has(String(row.snapshot_id))) {
      throw new Error('violates foreign key constraint "warehouse_receipts_snapshot_id_fkey"');
    }
    const pairKey = `${row.supplier_id}::${row.sku}`;
    if (!this.supplierProducts.has(pairKey)) {
      throw new Error('violates foreign key constraint "fk_receipts_membership"');
    }
    for (const existing of this.warehouseReceipts.values()) {
      if (
        existing.supplier_id === row.supplier_id &&
        existing.external_receipt_ref === row.external_receipt_ref
      ) {
        throw new Error('duplicate key value violates unique constraint "uq_receipts_supplier_ext_ref"');
      }
    }
    this.warehouseReceipts.set(String(row.receipt_id), row);
  }
}
describe('Domain Migration 0001 + 0002 Seed & Foreign-Key Verification', () => {
  const migrationsDir = resolve(process.cwd(), 'db/migrations');
  it('orders 0001_initial_schema and 0002_seed_synthetic_domain sequentially with required DDL and seed statements', async () => {
    const files = await loadMigrationFiles(migrationsDir);
    expect(files.map((f) => f.version)).toEqual([
      '0001_initial_schema',
      '0002_seed_synthetic_domain',
    ]);
  });
  it('migrates an empty database, seeds linked/unlinked records, and enforces FK & unique constraints', async () => {
    const db = new RelationalDomainHarness();
    const applied = await applyMigrations(db, migrationsDir);
    expect(applied.newlyApplied).toEqual([
      '0001_initial_schema',
      '0002_seed_synthetic_domain',
    ]);
    const summary = await verifyDomainSeedAndConstraints(db);
    expect(summary).toEqual({
      suppliersCount: 3,
      productsCount: 2,
      membershipsCount: 3,
      snapshotsCount: 1,
      receiptsCount: 1,
      linkedTomatoSuppliers: ['sup_gvp_001', 'sup_sun_002'],
      unlinkedCheckPassed: true,
      missingSnapshotFkRejected: true,
    });
    db.insertSnapshot({
      snapshot_id: 'snap_20261209_0043',
      supplier_id: 'sup_sun_002',
      sku: 'sku_tomato_roma_crate',
      source_message_id: 'msg_sun_20261209_001',
      source_version: '1.0',
      warehouse_id: 'wh_ndc_014',
      unit: 'crates',
      reported_quantity: 150,
      submitted_at: '2026-12-09T07:00:00Z',
      status: 'PENDING_RECEIPT',
    });
    db.insertReceipt({
      receipt_id: 'rcpt_20261209_0119',
      snapshot_id: 'snap_20261209_0043',
      supplier_id: 'sup_sun_002',
      sku: 'sku_tomato_roma_crate',
      source_message_id: 'msg_ndc_20261209_089',
      external_receipt_ref: 'ext_rcpt_20261209_089',
      warehouse_id: 'wh_ndc_014',
      unit: 'crates',
      received_quantity: 150,
      received_at: '2026-12-09T11:30:00Z',
    });
    expect(db.warehouseReceipts.size).toBe(2);
    expect(() =>
      db.insertReceipt({
        receipt_id: 'rcpt_duplicate_ext_ref',
        snapshot_id: 'snap_20261209_0042',
        supplier_id: 'sup_gvp_001',
        sku: 'sku_tomato_roma_crate',
        source_message_id: 'msg_ndc_20261209_090',
        external_receipt_ref: 'ext_rcpt_20261209_088',
        warehouse_id: 'wh_ndc_014',
        unit: 'crates',
        received_quantity: 210,
        received_at: '2026-12-09T11:35:00Z',
      })
    ).toThrow('uq_receipts_supplier_ext_ref');
    expect(() =>
      db.insertMembership('spm_bad_sup', 'sup_missing_999', 'sku_tomato_roma_crate', 'ACTIVE')
    ).toThrow('supplier_products_supplier_id_fkey');
    expect(() =>
      db.insertMembership('spm_bad_sku', 'sup_gvp_001', 'sku_missing_999', 'ACTIVE')
    ).toThrow('supplier_products_sku_fkey');
  });
});
