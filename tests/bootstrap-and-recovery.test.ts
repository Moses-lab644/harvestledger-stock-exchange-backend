import { describe, it, expect } from 'vitest';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { loadDatabaseConfig } from '../src/config/database.js';
import { runBootstrapVerification } from '../src/db/bootstrap-verify.js';
import { applyMigrations, getMigrationStatus } from '../src/db/migrator.js';
import { seedTraceableReferenceData } from '../src/db/seed.js';
import { assertSafeTestResetTarget } from '../src/db/seed-verification.js';
import { PostgresPersistenceReadinessProbe } from '../src/persistence/readiness.js';
describe('Fresh-Database Bootstrap Verification & Migration Fault Recovery', () => {
  const canRunLivePg =
    Boolean(process.env.DATABASE_URL?.trim()) && process.env.TEST_DB_RESET === 'true';
  it.skipIf(!canRunLivePg)(
    'bootstraps an empty test database end-to-end (migrations, reference seed, readiness check, and integrity queries)',
    async () => {
      const report = await runBootstrapVerification(process.env);
      expect(report.migrationsApplied).toEqual([
        '0001_initial_schema', '0002_seed_synthetic_domain', '0003_inventory_effects_and_reconciliation',
        '0004_integrity_and_operational_indexes', '0005_baseline_schema_verification_comments',
        '0006_schema_migrations_ledger_baseline', '0007_warehouses_and_traceable_references',
      ]);
      expect(report.appliedCount).toBe(7);
      expect(report.pendingCount).toBe(0);
      expect(report.seedCounts).toEqual({ suppliers: 3, products: 2, warehouses: 2, supplierProducts: 3 });
      expect(report.readiness).toEqual({ reachable: true, checked: true, reason: 'PostgreSQL connectivity verified' });
      expect(report.healthHttpStatus).toBe(200);
      expect(report.traceableJoinCount).toBeGreaterThanOrEqual(1);
      expect(report.integrityGuardsVerified).toEqual({
        duplicateBusinessIdRejected: true, missingRequiredValueRejected: true, brokenForeignKeyRejected: true,
      });
    },
  );
  it.skipIf(!canRunLivePg)(
    'stops safely on an invalid migration without recording it in schema_migrations and recovers cleanly once the fault fixture is removed',
    async () => {
      const config = loadDatabaseConfig(process.env);
      const client = new Client({ connectionString: config.connectionString });
      assertSafeTestResetTarget(config, process.env, { host: client.host, database: client.database });
      const tempDir = mkdtempSync(join(tmpdir(), 'hl-fault-recovery-'));
      try {
        cpSync(resolve(process.cwd(), 'db/migrations'), tempDir, { recursive: true });
        const invalidMigrationPath = join(tempDir, '0008_invalid_schema_fault.sql');
        writeFileSync(invalidMigrationPath, 'ALTER TABLE non_existent_harvest_table ADD COLUMN broken_col INT NOT NULL;\n', 'utf8');
        await client.connect();
        try {
          await client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO CURRENT_USER;');
          await expect(applyMigrations(client, tempDir)).rejects.toThrow(/non_existent_harvest_table/i);
          const statusAfterFault = await getMigrationStatus(client, tempDir);
          expect(statusAfterFault.applied).toHaveLength(7);
          expect(statusAfterFault.pending).toEqual(['0008_invalid_schema_fault']);
          rmSync(invalidMigrationPath, { force: true });
          const recoveryRes = await applyMigrations(client, tempDir);
          expect(recoveryRes.newlyApplied).toEqual([]);
          expect(recoveryRes.alreadyApplied).toHaveLength(7);
          const recoveredSeed = await seedTraceableReferenceData(client);
          expect(recoveredSeed.warehouses).toBe(2);
          const readiness = await new PostgresPersistenceReadinessProbe(client).checkReachable();
          expect(readiness.reachable).toBe(true);
        } finally { await client.end(); }
      } finally { rmSync(tempDir, { recursive: true, force: true }); }
    },
  );
});
