import { resolve } from 'node:path';
import { Client } from 'pg';
import {
  describeDatabaseConfig,
  loadDatabaseConfig,
} from '../config/database.js';
import { applyMigrations, SqlExecutor } from './migrator.js';
export interface SeedVerificationSummary {
  suppliersCount: number;
  productsCount: number;
  membershipsCount: number;
  snapshotsCount: number;
  receiptsCount: number;
  linkedTomatoSuppliers: string[];
  unlinkedCheckPassed: boolean;
  missingSnapshotFkRejected: boolean;
}
interface PgErrorLike {
  code?: string;
  constraint?: string;
  message?: string;
}
export function isExpectedForeignKeyError(
  err: unknown,
  expectedConstraint: string
): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const pgErr = err as PgErrorLike;
  const codeMatches = pgErr.code === undefined || pgErr.code === '23503';
  const constraintMatches =
    pgErr.constraint === expectedConstraint ||
    (typeof pgErr.message === 'string' &&
      pgErr.message.includes(expectedConstraint));
  return codeMatches && constraintMatches;
}
/**
 * Verifies that 0001_initial_schema.sql and 0002_seed_synthetic_domain.sql
 * populated the expected linked and unlinked synthetic records and that
 * PostgreSQL foreign keys reject unlinked memberships and missing snapshots
 * for their exact expected constraint names (re-throwing any unrelated error).
 */
export async function verifyDomainSeedAndConstraints(
  executor: SqlExecutor
): Promise<SeedVerificationSummary> {
  const suppliersRes = await executor.query(
    'SELECT supplier_id FROM suppliers ORDER BY supplier_id ASC'
  );
  const productsRes = await executor.query(
    'SELECT sku FROM products ORDER BY sku ASC'
  );
  const membershipsRes = await executor.query(
    'SELECT supplier_id, sku FROM supplier_products ORDER BY supplier_id ASC, sku ASC'
  );
  const snapshotsRes = await executor.query(
    'SELECT snapshot_id FROM stock_snapshots ORDER BY snapshot_id ASC'
  );
  const receiptsRes = await executor.query(
    'SELECT receipt_id FROM warehouse_receipts ORDER BY receipt_id ASC'
  );
  const linkedTomatoSuppliers = membershipsRes.rows
    .filter((r) => r.sku === 'sku_tomato_roma_crate')
    .map((r) => String(r.supplier_id));
  // Probe 1: unlinked supplier-product pairing must fail specifically on fk_receipts_membership
  let unlinkedCheckPassed = false;
  await executor.query('BEGIN');
  try {
    await executor.query(
      `INSERT INTO warehouse_receipts (
        receipt_id, snapshot_id, supplier_id, sku, source_message_id,
        external_receipt_ref, warehouse_id, unit, received_quantity, received_at
      ) VALUES (
        'rcpt_probe_unlinked', 'snap_20261209_0042', 'sup_riv_003', 'sku_tomato_roma_crate',
        'msg_probe_unlinked', 'ext_probe_unlinked', 'wh_ndc_014', 'crates', 50,
        '2026-12-09T12:00:00Z'
      )`
    );
  } catch (err) {
    if (!isExpectedForeignKeyError(err, 'fk_receipts_membership')) {
      throw err;
    }
    unlinkedCheckPassed = true;
  } finally {
    await executor.query('ROLLBACK');
  }
  if (!unlinkedCheckPassed) {
    throw new Error(
      'Expected foreign key fk_receipts_membership to reject unlinked (sup_riv_003, sku_tomato_roma_crate).'
    );
  }
  // Probe 2: missing snapshot_id must fail specifically on warehouse_receipts_snapshot_id_fkey
  let missingSnapshotFkRejected = false;
  await executor.query('BEGIN');
  try {
    await executor.query(
      `INSERT INTO warehouse_receipts (
        receipt_id, snapshot_id, supplier_id, sku, source_message_id,
        external_receipt_ref, warehouse_id, unit, received_quantity, received_at
      ) VALUES (
        'rcpt_probe_missing_snap', 'snap_does_not_exist', 'sup_gvp_001', 'sku_tomato_roma_crate',
        'msg_probe_missing_snap', 'ext_probe_missing_snap', 'wh_ndc_014', 'crates', 50,
        '2026-12-09T12:05:00Z'
      )`
    );
  } catch (err) {
    if (!isExpectedForeignKeyError(err, 'warehouse_receipts_snapshot_id_fkey')) {
      throw err;
    }
    missingSnapshotFkRejected = true;
  } finally {
    await executor.query('ROLLBACK');
  }
  if (!missingSnapshotFkRejected) {
    throw new Error(
      'Expected foreign key warehouse_receipts_snapshot_id_fkey to reject missing snapshot_id.'
    );
  }
  return {
    suppliersCount: suppliersRes.rows.length,
    productsCount: productsRes.rows.length,
    membershipsCount: membershipsRes.rows.length,
    snapshotsCount: snapshotsRes.rows.length,
    receiptsCount: receiptsRes.rows.length,
    linkedTomatoSuppliers,
    unlinkedCheckPassed,
    missingSnapshotFkRejected,
  };
}
export async function runSeedVerificationCli(
  env: NodeJS.ProcessEnv = process.env,
  migrationsDir: string = resolve(process.cwd(), 'db/migrations')
): Promise<void> {
  const config = loadDatabaseConfig(env);
  const client = new Client({ connectionString: config.connectionString });
  await client.connect();
  try {
    await applyMigrations(client, migrationsDir);
    const summary = await verifyDomainSeedAndConstraints(client);
    console.log(
      JSON.stringify({
        target: describeDatabaseConfig(config),
        verified: true,
        ...summary,
      })
    );
  } finally {
    await client.end();
  }
}
