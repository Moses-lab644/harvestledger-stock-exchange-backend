import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  applyMigrations,
  getMigrationStatus,
  loadMigrationFiles,
  resetLocalDatabase,
  QueryResultLike,
  SqlExecutor,
} from '../src/db/migrator.js';
import { ConfigError, loadDatabaseConfig } from '../src/config/database.js';
import { runMigrationCli } from '../src/db/migrate.js';
class FakePostgresExecutor implements SqlExecutor {
  public appliedRows: Array<{
    version: string;
    checksum: string;
    applied_at: Date;
  }> = [];
  public executedMigrationSql: string[] = [];
  public schemaResetCount = 0;
  private stagedRows: Array<{
    version: string;
    checksum: string;
    applied_at: Date;
  }> | null = null;
  private stagedSql: string[] = [];
  async query(sql: string, params: unknown[] = []): Promise<QueryResultLike> {
    const trimmed = sql.trim();
    if (trimmed === 'DROP SCHEMA IF EXISTS public CASCADE') {
      this.appliedRows = [];
      this.executedMigrationSql = [];
      this.schemaResetCount += 1;
      return { rows: [] };
    }
    if (
      trimmed === 'CREATE SCHEMA public' ||
      trimmed === 'GRANT ALL ON SCHEMA public TO CURRENT_USER'
    ) {
      return { rows: [] };
    }
    if (trimmed === 'BEGIN') {
      this.stagedRows = [...this.appliedRows];
      this.stagedSql = [];
      return { rows: [] };
    }
    if (trimmed === 'COMMIT') {
      if (this.stagedRows) {
        this.appliedRows = this.stagedRows;
        this.executedMigrationSql.push(...this.stagedSql);
        this.stagedRows = null;
        this.stagedSql = [];
      }
      return { rows: [] };
    }
    if (trimmed === 'ROLLBACK') {
      this.stagedRows = null;
      this.stagedSql = [];
      return { rows: [] };
    }
    if (trimmed.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')) {
      return { rows: [] };
    }
    if (trimmed.startsWith('SELECT version, checksum FROM schema_migrations')) {
      return {
        rows: [...this.appliedRows].sort((a, b) =>
          a.version.localeCompare(b.version)
        ),
      };
    }
    if (
      trimmed.startsWith('SELECT version, applied_at FROM schema_migrations')
    ) {
      return {
        rows: [...this.appliedRows].sort((a, b) =>
          a.version.localeCompare(b.version)
        ),
      };
    }
    if (trimmed.startsWith('INSERT INTO schema_migrations')) {
      const target = this.stagedRows ?? this.appliedRows;
      target.push({
        version: String(params[0]),
        checksum: String(params[1]),
        applied_at: new Date('2026-12-09T20:00:00Z'),
      });
      return { rows: [] };
    }
    if (trimmed.includes('SIMULATE_SQL_ERROR')) {
      throw new Error('Simulated PostgreSQL syntax/constraint failure');
    }
    if (this.stagedRows) {
      this.stagedSql.push(trimmed);
    } else {
      this.executedMigrationSql.push(trimmed);
    }
    return { rows: [] };
  }
}
describe('PostgreSQL Migration Workflow, Status & Restricted Local Reset', () => {
  let tempDir: string;
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'harvestledger-migrations-'));
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });
  it('loads repository baseline migration 0001_initial_schema.sql in deterministic order', async () => {
    const repoMigrationsDir = resolve(process.cwd(), 'db/migrations');
    const files = await loadMigrationFiles(repoMigrationsDir);
    expect(files.map((f) => f.version)).toContain('0001_initial_schema');
    expect(files[0].sql).toContain('CREATE TABLE IF NOT EXISTS suppliers');
    expect(files[0].sql).toContain('CREATE TABLE IF NOT EXISTS warehouse_receipts');
  });
  it('applies migrations in ascending order, skips already-applied migrations on re-run, and reports status', async () => {
    await writeFile(
      join(tempDir, '0002_second.sql'),
      'CREATE TABLE second_table (id INT PRIMARY KEY);'
    );
    await writeFile(
      join(tempDir, '0001_first.sql'),
      'CREATE TABLE first_table (id INT PRIMARY KEY);'
    );
    const db = new FakePostgresExecutor();
    const initialStatus = await getMigrationStatus(db, tempDir);
    expect(initialStatus.applied).toEqual([]);
    expect(initialStatus.pending).toEqual(['0001_first', '0002_second']);
    const firstRun = await applyMigrations(db, tempDir);
    expect(firstRun).toEqual({
      newlyApplied: ['0001_first', '0002_second'],
      alreadyApplied: [],
    });
    expect(db.executedMigrationSql).toEqual([
      'CREATE TABLE first_table (id INT PRIMARY KEY);',
      'CREATE TABLE second_table (id INT PRIMARY KEY);',
    ]);
    const secondRun = await applyMigrations(db, tempDir);
    expect(secondRun).toEqual({
      newlyApplied: [],
      alreadyApplied: ['0001_first', '0002_second'],
    });
    const postStatus = await getMigrationStatus(db, tempDir);
    expect(postStatus.applied).toHaveLength(2);
    expect(postStatus.pending).toEqual([]);
  });
  it('rejects edits to already-applied migrations to enforce append-only schema history', async () => {
    const filePath = join(tempDir, '0001_first.sql');
    await writeFile(filePath, 'CREATE TABLE first_table (id INT PRIMARY KEY);');
    const db = new FakePostgresExecutor();
    await applyMigrations(db, tempDir);
    await writeFile(
      filePath,
      'CREATE TABLE first_table (id INT PRIMARY KEY, extra TEXT);'
    );
    await expect(applyMigrations(db, tempDir)).rejects.toThrow(
      "Checksum mismatch for already-applied migration '0001_first'"
    );
  });
  it('rolls back failed migration without recording it in schema_migrations', async () => {
    await writeFile(
      join(tempDir, '0001_ok.sql'),
      'CREATE TABLE ok_table (id INT PRIMARY KEY);'
    );
    await writeFile(
      join(tempDir, '0002_broken.sql'),
      'SELECT SIMULATE_SQL_ERROR;'
    );
    const db = new FakePostgresExecutor();
    await expect(applyMigrations(db, tempDir)).rejects.toThrow(
      'Simulated PostgreSQL syntax/constraint failure'
    );
    expect(db.appliedRows.map((r) => r.version)).toEqual(['0001_ok']);
  });
  it('resets only confirmed dedicated local databases (harvestledger_dev / harvestledger_test) and blocks unsafe targets', async () => {
    await writeFile(
      join(tempDir, '0001_first.sql'),
      'CREATE TABLE first_table (id INT PRIMARY KEY);'
    );
    const db = new FakePostgresExecutor();
    const devConfig = loadDatabaseConfig({
      DATABASE_URL:
        'postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_dev',
    });
    // 1. Blocks unconfirmed reset
    await expect(
      resetLocalDatabase(db, devConfig, tempDir, false)
    ).rejects.toThrow('--confirm-local-reset');
    // 2. Blocks non-local host even when confirmed
    const remoteConfig = loadDatabaseConfig({
      DATABASE_URL:
        'postgresql://harvest_dev:change-me-local-only@https://example.com',
    });
    await expect(
      resetLocalDatabase(db, remoteConfig, tempDir, true)
    ).rejects.toThrow('non-local host');
    // 3. Blocks non-disposable database name even on localhost
    const otherDbConfig = loadDatabaseConfig({
      DATABASE_URL:
        'postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_staging',
    });
    await expect(
      resetLocalDatabase(db, otherDbConfig, tempDir, true)
    ).rejects.toThrow('restricted to dedicated local databases');
    // 4. Succeeds on confirmed localhost harvestledger_dev and re-applies migrations cleanly
    await applyMigrations(db, tempDir);
    const resetResult = await resetLocalDatabase(db, devConfig, tempDir, true);
    expect(db.schemaResetCount).toBe(1);
    expect(resetResult).toEqual({
      newlyApplied: ['0001_first'],
      alreadyApplied: [],
    });
    const statusAfterReset = await getMigrationStatus(db, tempDir);
    expect(statusAfterReset.applied).toHaveLength(1);
    expect(statusAfterReset.pending).toEqual([]);
  });
  it('requires valid DATABASE_URL configuration in process environment before connecting', async () => {
    await expect(runMigrationCli('status', {})).rejects.toThrow(ConfigError);
  });
});
