import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { buildApp } from '../app.js';
import { DatabaseConfig, describeDatabaseConfig, loadDatabaseConfig } from '../config/database.js';
import { loadEnvFileIfPresent } from '../env-file.js';
import { PostgresPersistenceReadinessProbe } from '../persistence/readiness.js';
import { applyMigrations, getMigrationStatus, SqlExecutor } from './migrator.js';
import { ReferenceSeedReport, seedTraceableReferenceData } from './seed.js';
import { assertSafeTestResetTarget } from './seed-verification.js';
export interface BootstrapVerificationReport {
  target: string;
  migrationsApplied: string[];
  appliedCount: number;
  pendingCount: number;
  seedCounts: ReferenceSeedReport['counts'];
  expectedRecords: {
    supplierIds: string[];
    productSkus: string[];
    warehouseIds: string[];
    traceableReceipts: Array<{ receiptId: string; supplierCode: string; sku: string; warehouseCode: string }>;
  };
  readiness: { reachable: boolean; checked: boolean; reason: string };
  healthHttpStatus: number;
  integrityGuardsVerified: {
    duplicateBusinessIdRejected: boolean;
    missingRequiredValueRejected: boolean;
    brokenForeignKeyRejected: boolean;
  };
}
export async function verifyBootstrappedDatabase(
  executor: SqlExecutor,
  config: DatabaseConfig,
  migrationsDir: string = resolve(process.cwd(), 'db/migrations'),
  migrationsApplied: string[] = [],
  seedCounts?: ReferenceSeedReport['counts'],
): Promise<BootstrapVerificationReport> {
  const status = await getMigrationStatus(executor, migrationsDir);
  const resolvedCounts = seedCounts ?? (await seedTraceableReferenceData(executor));
  const readinessProbe = new PostgresPersistenceReadinessProbe(executor);
  const readiness = await readinessProbe.checkReachable();
  const app = buildApp({ logger: false, readinessProbe });
  let healthHttpStatus = 0;
  try {
    const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
    healthHttpStatus = res.statusCode;
  } finally {
    await app.close();
  }
  const supRows = await executor.query('SELECT supplier_id FROM suppliers ORDER BY supplier_id ASC');
  const prodRows = await executor.query('SELECT sku FROM products ORDER BY sku ASC');
  const whRows = await executor.query('SELECT warehouse_id FROM warehouses ORDER BY warehouse_id ASC');
  const joinRes = await executor.query(`
    SELECT r.receipt_id, s.supplier_code, p.sku, w.warehouse_code
    FROM warehouse_receipts r
    JOIN suppliers s ON s.supplier_id = r.supplier_id
    JOIN products p ON p.sku = r.sku
    JOIN warehouses w ON w.warehouse_id = r.warehouse_id
    ORDER BY r.receipt_id ASC
  `);
  let duplicateBusinessIdRejected = false;
  let missingRequiredValueRejected = false;
  let brokenForeignKeyRejected = false;
  await executor.query('BEGIN');
  try {
    await executor.query('SAVEPOINT sp_dup');
    try {
      await executor.query("INSERT INTO warehouses (warehouse_id, warehouse_code, name, region_code) VALUES ('wh_probe_dup', 'NDC-NORTH-14', 'Dup', 'NORTH-01')");
    } catch (err) {
      duplicateBusinessIdRejected = (err as { code?: string })?.code === '23505';
      await executor.query('ROLLBACK TO SAVEPOINT sp_dup');
    }
    await executor.query('SAVEPOINT sp_null');
    try {
      await executor.query("INSERT INTO warehouses (warehouse_id, warehouse_code, name, region_code) VALUES ('wh_probe_null', 'NDC-NULL', NULL, 'NORTH-01')");
    } catch (err) {
      missingRequiredValueRejected = (err as { code?: string })?.code === '23502';
      await executor.query('ROLLBACK TO SAVEPOINT sp_null');
    }
    await executor.query('SAVEPOINT sp_fk');
    try {
      await executor.query("INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at) VALUES ('snap_probe_fk', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_probe_fk', '1.0', 'wh_nonexistent', 'crates', 10, '2026-12-10T08:00:00Z')");
    } catch (err) {
      brokenForeignKeyRejected = (err as { code?: string })?.code === '23503';
      await executor.query('ROLLBACK TO SAVEPOINT sp_fk');
    }
  } finally {
    await executor.query('ROLLBACK');
  }
  return {
    target: describeDatabaseConfig(config),
    migrationsApplied,
    appliedCount: status.applied.length,
    pendingCount: status.pending.length,
    seedCounts: resolvedCounts,
    expectedRecords: {
      supplierIds: supRows.rows.map((r) => String(r.supplier_id)),
      productSkus: prodRows.rows.map((r) => String(r.sku)),
      warehouseIds: whRows.rows.map((r) => String(r.warehouse_id)),
      traceableReceipts: joinRes.rows.map((r) => ({
        receiptId: String(r.receipt_id),
        supplierCode: String(r.supplier_code),
        sku: String(r.sku),
        warehouseCode: String(r.warehouse_code),
      })),
    },
    readiness,
    healthHttpStatus,
    integrityGuardsVerified: { duplicateBusinessIdRejected, missingRequiredValueRejected, brokenForeignKeyRejected },
  };
}
export async function runBootstrapVerification(
  env: NodeJS.ProcessEnv = process.env,
  migrationsDir: string = resolve(process.cwd(), 'db/migrations'),
): Promise<BootstrapVerificationReport> {
  if (env === process.env) {
    const envFailure = loadEnvFileIfPresent();
    if (envFailure) throw new Error(JSON.stringify(envFailure));
  }
  const config = loadDatabaseConfig(env);
  const client = new Client({ connectionString: config.connectionString });
  assertSafeTestResetTarget(config, env, { host: client.host, database: client.database });
  await client.connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
    await client.query('GRANT ALL ON SCHEMA public TO CURRENT_USER');
    const migrationRes = await applyMigrations(client, migrationsDir);
    const seedCounts = await seedTraceableReferenceData(client);
    const report = await verifyBootstrappedDatabase(client, config, migrationsDir, migrationRes.newlyApplied, seedCounts);
    console.log(JSON.stringify(report));
    return report;
  } finally {
    await client.end();
  }
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  runBootstrapVerification().catch((err: unknown) => {
    console.error(`Bootstrap verification failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
