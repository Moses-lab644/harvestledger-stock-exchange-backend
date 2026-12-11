import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { buildApp } from '../app.js';
import { describeDatabaseConfig, loadDatabaseConfig } from '../config/database.js';
import { loadEnvFileIfPresent } from '../env-file.js';
import { PostgresPersistenceReadinessProbe } from '../persistence/readiness.js';
import { applyMigrations, getMigrationStatus } from './migrator.js';
import { ReferenceSeedReport, seedTraceableReferenceData } from './seed.js';
import { assertSafeTestResetTarget } from './seed-verification.js';
export interface BootstrapVerificationReport {
  target: string;
  migrationsApplied: string[];
  appliedCount: number;
  pendingCount: number;
  seedCounts: ReferenceSeedReport['counts'];
  readiness: { reachable: boolean; checked: boolean; reason: string };
  healthHttpStatus: number;
  traceableJoinCount: number;
  integrityGuardsVerified: {
    duplicateBusinessIdRejected: boolean;
    missingRequiredValueRejected: boolean;
    brokenForeignKeyRejected: boolean;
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
    // 1. Start from a completely empty schema (no tables, no ledger, no seed data)
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
    await client.query('GRANT ALL ON SCHEMA public TO CURRENT_USER');
    // 2. Apply all ordered SQL migrations
    const migrationRes = await applyMigrations(client, migrationsDir);
    const status = await getMigrationStatus(client, migrationsDir);
    // 3. Seed documented synthetic reference data
    const seedCounts = await seedTraceableReferenceData(client);
    // 4. Verify database-backed readiness probe and /api/v1/health boundary
    const readinessProbe = new PostgresPersistenceReadinessProbe(client);
    const readiness = await readinessProbe.checkReachable();
    const app = buildApp({ logger: false, readinessProbe });
    let healthHttpStatus = 0;
    try {
      const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
      healthHttpStatus = res.statusCode;
    } finally {
      await app.close();
    }
    // 5. Execute representative relational traceability and constraint-guard queries
    const joinRes = await client.query(`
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
    await client.query('BEGIN');
    try {
      await client.query('SAVEPOINT sp_dup');
      try {
        await client.query(
          "INSERT INTO warehouses (warehouse_id, warehouse_code, name, region_code) VALUES ('wh_probe_dup', 'NDC-NORTH-14', 'Dup', 'NORTH-01')",
        );
      } catch (err) {
        duplicateBusinessIdRejected = (err as { code?: string })?.code === '23505';
        await client.query('ROLLBACK TO SAVEPOINT sp_dup');
      }
      await client.query('SAVEPOINT sp_null');
      try {
        await client.query(
          "INSERT INTO warehouses (warehouse_id, warehouse_code, name, region_code) VALUES ('wh_probe_null', 'NDC-NULL', NULL, 'NORTH-01')",
        );
      } catch (err) {
        missingRequiredValueRejected = (err as { code?: string })?.code === '23502';
        await client.query('ROLLBACK TO SAVEPOINT sp_null');
      }
      await client.query('SAVEPOINT sp_fk');
      try {
        await client.query(
          "INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at) VALUES ('snap_probe_fk', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_probe_fk', '1.0', 'wh_nonexistent', 'crates', 10, '2026-12-10T08:00:00Z')",
        );
      } catch (err) {
        brokenForeignKeyRejected = (err as { code?: string })?.code === '23503';
        await client.query('ROLLBACK TO SAVEPOINT sp_fk');
      }
    } finally {
      await client.query('ROLLBACK');
    }
    const report: BootstrapVerificationReport = {
      target: describeDatabaseConfig(config),
      migrationsApplied: migrationRes.newlyApplied,
      appliedCount: status.applied.length,
      pendingCount: status.pending.length,
      seedCounts,
      readiness,
      healthHttpStatus,
      traceableJoinCount: joinRes.rows.length,
      integrityGuardsVerified: {
        duplicateBusinessIdRejected,
        missingRequiredValueRejected,
        brokenForeignKeyRejected,
      },
    };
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
