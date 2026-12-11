import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { runMigrationCli } from '../src/db/migrate.js';
import {
  applyMigrations,
  computeChecksum,
  getMigrationStatus,
  loadMigrationFiles,
  SqlExecutor,
} from '../src/db/migrator.js';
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
    ]);
  });
  it('defines suppliers and products in 0001_initial_schema.sql and schema_migrations in 0006 + runner', () => {
    const initialSql = readFileSync(
      resolve(process.cwd(), 'db/migrations/0001_initial_schema.sql'),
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
    expect(ledgerSql).toContain('CREATE TABLE IF NOT EXISTS schema_migrations');
  });
  it('strictly rejects any edit to an already-applied migration without compatibility exceptions', async () => {
    const initialSql = readFileSync(
      resolve(process.cwd(), 'db/migrations/0001_initial_schema.sql'),
      'utf8',
    );
    const recordedChecksum = computeChecksum(initialSql);
    const executor: SqlExecutor = {
      async query(sql: string) {
        if (sql.includes('SELECT version, checksum FROM schema_migrations')) {
          return {
            rows: [{ version: '0001_initial_schema', checksum: recordedChecksum }],
          };
        }
        return { rows: [] };
      },
    };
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
  const canRunLivePg =
    Boolean(process.env.DATABASE_URL?.trim()) && process.env.TEST_DB_RESET === 'true';
  it.skipIf(!canRunLivePg)(
    'executes two consecutive migration runs against a fresh PostgreSQL database and leaves ledger, suppliers, and products usable',
    async () => {
      const dbUrl = process.env.DATABASE_URL!;
      const migrationsDir = resolve(process.cwd(), 'db/migrations');
      const client = new Client({ connectionString: dbUrl });
      await client.connect();
      try {
        await client.query('DROP SCHEMA IF EXISTS public CASCADE');
        await client.query('CREATE SCHEMA public');
        await client.query('GRANT ALL ON SCHEMA public TO CURRENT_USER');
      } finally {
        await client.end();
      }
      // Run 1: applies all 6 forward-only migrations
      await runMigrationCli('up', { DATABASE_URL: dbUrl }, migrationsDir);
      // Run 2: repeat run applies nothing new
      await runMigrationCli('up', { DATABASE_URL: dbUrl }, migrationsDir);
      await runMigrationCli('status', { DATABASE_URL: dbUrl }, migrationsDir);
      const verifyClient = new Client({ connectionString: dbUrl });
      await verifyClient.connect();
      try {
        const status = await getMigrationStatus(verifyClient, migrationsDir);
        expect(status.applied).toHaveLength(6);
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