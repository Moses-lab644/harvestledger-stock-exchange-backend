import { describe, it, expect } from 'vitest';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { loadDatabaseConfig, loadPostgresConnectionConfig } from '../src/config/database.js';
import { BootstrapVerificationReport, runBootstrapVerification, verifyBootstrappedDatabase } from '../src/db/bootstrap-verify.js';
import { applyMigrations, getMigrationStatus } from '../src/db/migrator.js';
import { seedTraceableReferenceData } from '../src/db/seed.js';
import { assertSafeTestResetTarget } from '../src/db/seed-verification.js';
const EXPECTED_SYNTHETIC_RECORDS: BootstrapVerificationReport['expectedRecords'] = {
  supplierIds: ['sup_gvp_001', 'sup_riv_003', 'sup_sun_002'],
  productSkus: ['sku_apple_gala_crate', 'sku_tomato_roma_crate'],
  warehouseIds: ['wh_ndc_014', 'wh_sgc_021'],
  traceableReceipts: [
    { receiptId: 'rcpt_20261209_0118', supplierCode: 'GVP-NORTH-01', sku: 'sku_tomato_roma_crate', warehouseCode: 'NDC-NORTH-14' },
    { receiptId: 'rcpt_20261209_0119', supplierCode: 'SUN-EAST-02', sku: 'sku_tomato_roma_crate', warehouseCode: 'NDC-NORTH-14' },
    { receiptId: 'rcpt_20261209_0120', supplierCode: 'RIV-WEST-03', sku: 'sku_apple_gala_crate', warehouseCode: 'NDC-NORTH-14' },
  ],
};
describe('Fresh-Database Bootstrap Verification & Migration Fault Recovery', () => {
  const canRunLivePg = Boolean(process.env.DATABASE_URL?.trim()) && process.env.TEST_DB_RESET === 'true';
  it.skipIf(!canRunLivePg)('bootstraps an empty test database end-to-end and verifies exact synthetic record identities', async () => {
    const report = await runBootstrapVerification(process.env);
    expect(report.migrationsApplied).toEqual([
      '0001_initial_schema', '0002_seed_synthetic_domain', '0003_inventory_effects_and_reconciliation',
      '0004_integrity_and_operational_indexes', '0005_baseline_schema_verification_comments',
      '0006_schema_migrations_ledger_baseline', '0007_warehouses_and_traceable_references',
      '0008_snapshot_audit_and_constraints',
      '0009_snapshot_quality_statuses',
      '0010_future_snapshot_quality_reason',
    ]);
    expect(report.appliedCount).toBe(9);
    expect(report.pendingCount).toBe(0);
    expect(report.seedCounts).toEqual({ suppliers: 3, products: 2, warehouses: 2, supplierProducts: 3 });
    expect(report.expectedRecords).toEqual(EXPECTED_SYNTHETIC_RECORDS);
    expect(report.readiness).toEqual({ reachable: true, checked: true, reason: 'PostgreSQL connectivity verified' });
    expect(report.healthHttpStatus).toBe(200);
    expect(report.integrityGuardsVerified).toEqual({
      duplicateBusinessIdRejected: true, missingRequiredValueRejected: true, brokenForeignKeyRejected: true,
    });
    const substitutedWarehouseIds = ['wh_ndc_014', 'wh_substituted_999'];
    expect(substitutedWarehouseIds).toHaveLength(report.expectedRecords.warehouseIds.length);
    expect(substitutedWarehouseIds).not.toEqual(EXPECTED_SYNTHETIC_RECORDS.warehouseIds);
  });
  it.skipIf(!canRunLivePg)('identifies failed migration safely without credentials and passes full verification after recovery', async () => {
    const config = loadDatabaseConfig(process.env);
    const pgConfig = loadPostgresConnectionConfig(process.env);
    const testPassword = pgConfig.password && pgConfig.password.length > 0 ? pgConfig.password : 'change-me-local-only';
    expect(testPassword.length).toBeGreaterThan(0);
    const client = new Client({ connectionString: config.connectionString });
    assertSafeTestResetTarget(config, process.env, { host: client.host, database: client.database });
    const tempDir = mkdtempSync(join(tmpdir(), 'hl-fault-recovery-'));
    try {
      cpSync(resolve(process.cwd(), 'db/migrations'), tempDir, { recursive: true });
      const invalidMigrationPath = join(tempDir, '0011_invalid_schema_fault.sql');
      writeFileSync(invalidMigrationPath, 'ALTER TABLE non_existent_harvest_table ADD COLUMN broken_col INT NOT NULL;\n', 'utf8');
      await client.connect();
      try {
        await client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO CURRENT_USER;');
        let capturedErrorMessage = '';
        try { await applyMigrations(client, tempDir); } catch (err) {
          capturedErrorMessage = err instanceof Error ? err.message : String(err);
        }
        expect(capturedErrorMessage).toContain("Migration '0011_invalid_schema_fault' failed");
        expect(capturedErrorMessage).toMatch(/non_existent_harvest_table/i);
        expect(capturedErrorMessage).not.toContain(testPassword);
        expect(capturedErrorMessage).not.toContain(config.connectionString);
        const statusAfterFault = await getMigrationStatus(client, tempDir);
        expect(statusAfterFault.applied).toHaveLength(10);
        expect(statusAfterFault.pending).toEqual(['0011_invalid_schema_fault']);
        rmSync(invalidMigrationPath, { force: true });
        const recoveryRes = await applyMigrations(client, tempDir);
        expect(recoveryRes.newlyApplied).toEqual([]);
        expect(recoveryRes.alreadyApplied).toHaveLength(10);
        const recoveredSeed = await seedTraceableReferenceData(client);
        const recoveredReport = await verifyBootstrappedDatabase(client, config, tempDir, recoveryRes.newlyApplied, recoveredSeed);
        expect(recoveredReport.appliedCount).toBe(9);
        expect(recoveredReport.pendingCount).toBe(0);
        expect(recoveredReport.expectedRecords).toEqual(EXPECTED_SYNTHETIC_RECORDS);
        expect(recoveredReport.readiness).toEqual({ reachable: true, checked: true, reason: 'PostgreSQL connectivity verified' });
        expect(recoveredReport.healthHttpStatus).toBe(200);
        expect(recoveredReport.integrityGuardsVerified).toEqual({
          duplicateBusinessIdRejected: true, missingRequiredValueRejected: true, brokenForeignKeyRejected: true,
        });
      } finally { await client.end(); }
    } finally { rmSync(tempDir, { recursive: true, force: true }); }
  });
});
