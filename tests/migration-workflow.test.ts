import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { loadDatabaseConfig } from '../src/config/database.js';
import { runMigrationCli } from '../src/db/migrate.js';
import {
  applyMigrations,
  computeChecksum,
  getMigrationStatus,
  loadMigrationFiles,
  SqlExecutor,
} from '../src/db/migrator.js';
import { assertSafeTestResetTarget } from '../src/db/seed-verification.js';
describe('Forward-Only SQL Migration Workflow & Initial Schema Baseline', () => {
  it('orders forward-only SQL migrations sequentially from 0001_initial_schema through 0006', async () => {
    const migrations = await loadMigrationFiles(resolve(process.cwd(), 'db/migrations'));
    expect(migrations.map((m) => m.version)).toEqual([
      '0001_initial_schema',
      '0002_seed_synthetic_domain',
      '0003_inventory_effects_and_reconciliation',
      '0004_integrity_and_operational_indexes',
      '0005_baseline_schema_verification_comments',
      '0006_schema_migrations_ledger_baseline',
      '0007_warehouses_and_traceable_references',
      '0008_snapshot_audit_and_constraints',
      '0009_snapshot_quality_statuses',
      '0010_future_snapshot_quality_reason',
    ]);
  });
  it('defines suppliers and products in 0001_initial_schema.sql and schema_migrations in 0006 + runner', () => {
    const initialSql = readFileSync(
      resolve(process.cwd(), 'db/migrations/0001_initial_schema.sql'),
      'utf8',
    );
    const baselineSql = readFileSync(
      resolve(process.cwd(), 'db/baseline/0001_initial_baseline.sql'),
      'utf8',
    );
    const ledgerSql = readFileSync(
      resolve(process.cwd(), 'db/migrations/0006_schema_migrations_ledger_baseline.sql'),
      'utf8',
    );
    expect(initialSql).toContain('CREATE TABLE IF NOT EXISTS suppliers');
    expect(initialSql).toMatch(/supplier_id\s+VARCHAR\(64\)\s+PRIMARY KEY/);
    expect(initialSql).toMatch(/supplier_code\s+VARCHAR\(64\)\s+NOT NULL UNIQUE/);
    expect(initialSql).toMatch(/created_at\s+TIMESTAMPTZ\s+NOT NULL DEFAULT NOW\(\)/);
    expect(initialSql).toMatch(/updated_at\s+TIMESTAMPTZ\s+NOT NULL DEFAULT NOW\(\)/);
    expect(initialSql).toContain('CREATE TABLE IF NOT EXISTS products');
    expect(initialSql).toMatch(/sku\s+VARCHAR\(64\)\s+PRIMARY KEY/);
    expect(initialSql).toMatch(/default_unit\s+VARCHAR\(32\)\s+NOT NULL/);
    expect(baselineSql).toContain('CREATE TABLE IF NOT EXISTS schema_migrations');
    expect(baselineSql).toContain('CREATE TABLE IF NOT EXISTS suppliers');
    expect(baselineSql).toContain('CREATE TABLE IF NOT EXISTS products');
    expect(baselineSql).toContain('CREATE TABLE IF NOT EXISTS schema_migrations');
    expect(baselineSql).toContain('CREATE TABLE IF NOT EXISTS suppliers');
    expect(baselineSql).toContain('CREATE TABLE IF NOT EXISTS products');
    expect(ledgerSql).toContain('CREATE TABLE IF NOT EXISTS schema_migrations');
  });
  it('strictly rejects any edit to an already-applied migration and preserves existing 0001 history on upgrade', async () => {
    const initialSql = readFileSync(
      resolve(process.cwd(), 'db/migrations/0001_initial_schema.sql'),
      'utf8',
    );
    const recordedChecksum = computeChecksum(initialSql);
    expect(recordedChecksum).toBe(
      '661f6a5b72c05f37e910fcb0adee86ba60ea450c943f4c0c3506decdf5aa58d5',
    );
    const insertedVersions: string[] = [];
    const executor: SqlExecutor = {
      async query(sql: string, params?: unknown[]) {
        if (sql.includes('SELECT version, checksum FROM schema_migrations')) {
          return {
            rows: [{ version: '0001_initial_schema', checksum: recordedChecksum }],
          };
        }
        if (sql.startsWith('INSERT INTO schema_migrations') && params) {
          insertedVersions.push(String(params[0]));
        }
        return { rows: [] };
      },
    };
    const upgradeResult = await applyMigrations(
      executor,
      resolve(process.cwd(), 'db/migrations'),
    );
    expect(upgradeResult.alreadyApplied).toEqual(['0001_initial_schema']);
    expect(upgradeResult.newlyApplied).toEqual([
      '0002_seed_synthetic_domain',
      '0003_inventory_effects_and_reconciliation',
      '0004_integrity_and_operational_indexes',
      '0005_baseline_schema_verification_comments',
      '0006_schema_migrations_ledger_baseline',
      '0007_warehouses_and_traceable_references',
      '0008_snapshot_audit_and_constraints',
      '0009_snapshot_quality_statuses',
      '0010_future_snapshot_quality_reason',
    ]);
    expect(insertedVersions).not.toContain('0001_initial_schema');
    const tempDir = mkdtempSync(join(tmpdir(), 'hl-mig-strict-'));
    try {
      const tamperedSql = `${initialSql}\n-- unauthorized edit\n`;
      writeFileSync(join(tempDir, '0001_initial_schema.sql'), tamperedSql, 'utf8');
      await expect(applyMigrations(executor, tempDir)).rejects.toThrow(
        /Checksum mismatch for already-applied migration '0001_initial_schema'/,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
  it('rejects a modified baseline containing the original 0001 text before executing any SQL on a fresh database', async () => {
    const origBaseline = readFileSync(
      resolve(process.cwd(), 'db/baseline/0001_initial_baseline.sql'),
      'utf8',
    );
    const executedSql: string[] = [];
    const freshExecutor: SqlExecutor = {
      async query(sql: string) {
        executedSql.push(sql);
        if (sql.includes('FROM schema_migrations')) {
          const err = Object.assign(new Error('relation "schema_migrations" does not exist'), { code: '42P01' });
          throw err;
        }
        return { rows: [] };
      },
    };

    const tempDir = mkdtempSync(join(tmpdir(), 'hl-baseline-drift-'));
    try {
      const driftedBaselinePath = join(tempDir, '0001_initial_baseline.sql');
      writeFileSync(
        driftedBaselinePath,
        `${origBaseline}\nCREATE TABLE unexpected_drift (id INT);\n`,
        'utf8',
      );
      await expect(
        applyMigrations(
          freshExecutor,
          resolve(process.cwd(), 'db/migrations'),
          driftedBaselinePath,
        ),
      ).rejects.toThrow(/Checksum mismatch for initial baseline '0001_initial_baseline\.sql'/);
      expect(executedSql).toEqual([]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects remote hosts, non-test databases, and missing TEST_DB_RESET=true before destructive schema reset', () => {
    const remoteCfg = loadDatabaseConfig({
      DATABASE_URL: 'postgresql://harvest_dev:secret@db.internal:5432/harvestledger_test',
    });
    expect(() =>
      assertSafeTestResetTarget(remoteCfg, { TEST_DB_RESET: 'true' }),
    ).toThrow(/non-local host/i);
    const nonTestDbCfg = loadDatabaseConfig({
      DATABASE_URL: 'postgresql://harvest_dev:secret@localhost:5432/harvestledger_dev',
    });
    expect(() =>
      assertSafeTestResetTarget(nonTestDbCfg, { TEST_DB_RESET: 'true' }),
    ).toThrow(/harvestledger_test/i);
    const testDbCfg = loadDatabaseConfig({
      DATABASE_URL: 'postgresql://harvest_dev:secret@localhost:5432/harvestledger_test',
    });
    expect(() => assertSafeTestResetTarget(testDbCfg, {})).toThrow(/TEST_DB_RESET=true/i);
  });
  const canRunLivePg =
    Boolean(process.env.DATABASE_URL?.trim()) && process.env.TEST_DB_RESET === 'true';
  it.skipIf(!canRunLivePg)(
    'executes two consecutive migration runs against a guarded disposable PostgreSQL test database and leaves ledger, suppliers, and products usable',
    async () => {
      const config = loadDatabaseConfig(process.env);
      const migrationsDir = resolve(process.cwd(), 'db/migrations');
      const client = new Client({ connectionString: config.connectionString });
      const effectiveTarget = { host: client.host, database: client.database };
      assertSafeTestResetTarget(config, process.env, effectiveTarget);
      await client.connect();
      try {
        await client.query('DROP SCHEMA IF EXISTS public CASCADE');
        await client.query('CREATE SCHEMA public');
        await client.query('GRANT ALL ON SCHEMA public TO CURRENT_USER');
      } finally {
        await client.end();
      }
      await runMigrationCli('up', { DATABASE_URL: config.connectionString }, migrationsDir);
      await runMigrationCli('up', { DATABASE_URL: config.connectionString }, migrationsDir);
      await runMigrationCli('status', { DATABASE_URL: config.connectionString }, migrationsDir);
      const verifyClient = new Client({ connectionString: config.connectionString });
      await verifyClient.connect();
      try {
        const status = await getMigrationStatus(verifyClient, migrationsDir);
        expect(status.applied).toHaveLength(10);
        expect(status.pending).toEqual([]);
        expect(status.applied[0]?.version).toBe('0001_initial_schema');
        const suppliers = await verifyClient.query(
          'SELECT supplier_id, supplier_code, name, status FROM suppliers ORDER BY supplier_id',
        );
        const products = await verifyClient.query(
          'SELECT sku, name, default_unit, status FROM products ORDER BY sku',
        );
        expect(suppliers.rows.length).toBeGreaterThanOrEqual(3);
        expect(products.rows.length).toBeGreaterThanOrEqual(2);
      } finally {
        await verifyClient.end();
      }
    },
  );
});
