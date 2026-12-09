import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  applyMigrations,
  getMigrationStatus,
  loadMigrationFiles,
  QueryResultLike,
  SqlExecutor,
} from '../src/db/migrator.js';
import { ConfigError } from '../src/config/database.js';
import { runMigrationCli } from '../src/db/migrate.js';
/**
 * In-memory PostgreSQL migration-state harness verifying transaction boundaries,
 * schema_migrations tracking, ordering, idempotency, and checksum immutability.
 */
class FakePostgresExecutor implements SqlExecutor {
  public appliedRows: Array<{
    version: string;
    checksum: string;
    applied_at: Date;
  }> = [];
  public executedMigrationSql: string[] = [];
  private stagedRows: Array<{
    version: string;
    checksum: string;
    applied_at: Date;
  }> | null = null;
  private stagedSql: string[] = [];
  async query(sql: string, params: unknown[] = []): Promise<QueryResultLike> {
    const trimmed = sql.trim();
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
describe('PostgreSQL Migration Workflow & Runner', () => {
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
    // Check status before applying
    const initialStatus = await getMigrationStatus(db, tempDir);
    expect(initialStatus.applied).toEqual([]);
    expect(initialStatus.pending).toEqual(['0001_first', '0002_second']);
    // First run applies 0001 then 0002 in order
    const firstRun = await applyMigrations(db, tempDir);
    expect(firstRun).toEqual({
      newlyApplied: ['0001_first', '0002_second'],
      alreadyApplied: [],
    });
    expect(db.executedMigrationSql).toEqual([
      'CREATE TABLE first_table (id INT PRIMARY KEY);',
      'CREATE TABLE second_table (id INT PRIMARY KEY);',
    ]);
    // Second run is idempotent: skips both
    const secondRun = await applyMigrations(db, tempDir);
    expect(secondRun).toEqual({
      newlyApplied: [],
      alreadyApplied: ['0001_first', '0002_second'],
    });
    // Status after applying shows 2 applied and 0 pending
    const postStatus = await getMigrationStatus(db, tempDir);
    expect(postStatus.applied).toHaveLength(2);
    expect(postStatus.pending).toEqual([]);
  });
  it('rejects edits to already-applied migrations to enforce append-only schema history', async () => {
    const filePath = join(tempDir, '0001_first.sql');
    await writeFile(filePath, 'CREATE TABLE first_table (id INT PRIMARY KEY);');
    const db = new FakePostgresExecutor();
    await applyMigrations(db, tempDir);
    // Mutate already-applied migration file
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
  it('requires valid DATABASE_URL configuration before connecting', async () => {
    await expect(runMigrationCli('status', {})).rejects.toThrow(ConfigError);
  });
});
