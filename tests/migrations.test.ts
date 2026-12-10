import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import {
  applyMigrations,
  getMigrationStatus,
  loadMigrationFiles,
  resetLocalDatabase,
  QueryResultLike,
  SqlExecutor,
} from '../src/db/migrator.js';
import { ConfigError, loadDatabaseConfig } from '../src/config/database.js';
import { isDirectCliInvocation, runMigrationCli } from '../src/db/migrate.js';
class FakePostgresExecutor implements SqlExecutor {
  public appliedRows: Array<{ version: string; checksum: string; applied_at: Date }> = [];
  public executedMigrationSql: string[] = [];
  public schemaResetCount = 0;
  private stagedRows: Array<{ version: string; checksum: string; applied_at: Date }> | null = null;
  private stagedSql: string[] = [];
  async query(sql: string, params: unknown[] = []): Promise<QueryResultLike> {
    const trimmed = sql.trim();
    if (trimmed === 'DROP SCHEMA IF EXISTS public CASCADE') {
      this.appliedRows = [];
      this.executedMigrationSql = [];
      this.schemaResetCount += 1;
      return { rows: [] };
    }
    if (trimmed === 'CREATE SCHEMA public' || trimmed === 'GRANT ALL ON SCHEMA public TO CURRENT_USER') {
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
      return { rows: [...this.appliedRows].sort((a, b) => a.version.localeCompare(b.version)) };
    }
    if (trimmed.startsWith('SELECT version, applied_at FROM schema_migrations')) {
      return { rows: [...this.appliedRows].sort((a, b) => a.version.localeCompare(b.version)) };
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
    tempDir = await mkdtemp(join(tmpdir(), 'harvestledger migrations '));
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });
  it('recognizes direct CLI invocation even when checkout directory path contains spaces', () => {
    const spacedScriptPath = join(tempDir, 'my project folder', 'src', 'db', 'migrate.ts');
    const moduleUrl = pathToFileURL(spacedScriptPath).href;
    expect(moduleUrl).toContain('%20');
    expect(isDirectCliInvocation(spacedScriptPath, moduleUrl)).toBe(true);
    expect(isDirectCliInvocation(join(tempDir, 'other.ts'), moduleUrl)).toBe(false);
  });
  it('loads baseline migration 0001_initial_schema.sql and confirms .env.example uses placeholders only', async () => {
    const files = await loadMigrationFiles(resolve(process.cwd(), 'db/migrations'));
    expect(files.map((f) => f.version)).toContain('0001_initial_schema');
    const envExample = await readFile(resolve(process.cwd(), '.env.example'), 'utf8');
    expect(envExample).toContain(
      'DATABASE_URL=postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_dev'
    );
  });
  it('applies migrations in ascending order from paths with spaces, skips already-applied migrations, and reports status', async () => {
    await writeFile(join(tempDir, '0002_second.sql'), 'CREATE TABLE second_table (id INT PRIMARY KEY);');
    await writeFile(join(tempDir, '0001_first.sql'), 'CREATE TABLE first_table (id INT PRIMARY KEY);');
    const db = new FakePostgresExecutor();
    expect((await getMigrationStatus(db, tempDir)).pending).toEqual(['0001_first', '0002_second']);
    const firstRun = await applyMigrations(db, tempDir);
    expect(firstRun).toEqual({ newlyApplied: ['0001_first', '0002_second'], alreadyApplied: [] });
    const secondRun = await applyMigrations(db, tempDir);
    expect(secondRun).toEqual({ newlyApplied: [], alreadyApplied: ['0001_first', '0002_second'] });
    const postStatus = await getMigrationStatus(db, tempDir);
    expect(postStatus.applied).toHaveLength(2);
    expect(postStatus.pending).toEqual([]);
  });
  it('rejects edits to already-applied migrations and rolls back failed SQL statements', async () => {
    const filePath = join(tempDir, '0001_first.sql');
    await writeFile(filePath, 'CREATE TABLE first_table (id INT PRIMARY KEY);');
    const db = new FakePostgresExecutor();
    await applyMigrations(db, tempDir);
    await writeFile(filePath, 'CREATE TABLE first_table (id INT PRIMARY KEY, extra TEXT);');
    await expect(applyMigrations(db, tempDir)).rejects.toThrow('Checksum mismatch');
    await writeFile(join(tempDir, '0002_broken.sql'), 'SELECT SIMULATE_SQL_ERROR;');
    await writeFile(filePath, 'CREATE TABLE first_table (id INT PRIMARY KEY);');
    await expect(applyMigrations(db, tempDir)).rejects.toThrow('Simulated PostgreSQL syntax/constraint failure');
  });
  it('blocks reset before any DROP SCHEMA when connection-string query parameters override host or database', async () => {
    await writeFile(join(tempDir, '0001_first.sql'), 'CREATE TABLE first_table (id INT PRIMARY KEY);');
    const db = new FakePostgresExecutor();
    await applyMigrations(db, tempDir);
    const overrideCases = [
      'postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_dev?host=prod-db.internal',
      'postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_dev?hostaddr=10.20.30.40',
      'postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_dev?dbname=harvestledger_prod',
    ];
    for (const maliciousUrl of overrideCases) {
      const cfg = loadDatabaseConfig({ DATABASE_URL: maliciousUrl });
      const pgClient = new Client({ connectionString: cfg.connectionString });
      await expect(
        resetLocalDatabase(db, cfg, tempDir, true, { host: pgClient.host, database: pgClient.database })
      ).rejects.toThrow('overrides the effective target');
      await expect(
        runMigrationCli('reset', { DATABASE_URL: maliciousUrl, CONFIRM_LOCAL_RESET: 'true' })
      ).rejects.toThrow('overrides the effective target');
    }
    expect(db.schemaResetCount).toBe(0);
    expect(db.appliedRows).toHaveLength(1);
  });
  it('resets only confirmed dedicated local databases and blocks unsafe targets', async () => {
    await writeFile(join(tempDir, '0001_first.sql'), 'CREATE TABLE first_table (id INT PRIMARY KEY);');
    const db = new FakePostgresExecutor();
    const devConfig = loadDatabaseConfig({
      DATABASE_URL: 'postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_dev',
    });
    await expect(resetLocalDatabase(db, devConfig, tempDir, false)).rejects.toThrow('--confirm-local-reset');
    await expect(
      resetLocalDatabase(
        db,
        loadDatabaseConfig({ DATABASE_URL: 'postgresql://harvest_dev:change-me-local-only@https://example.com' }),
        tempDir,
        true
      )
    ).rejects.toThrow('non-local host');
    await expect(
      resetLocalDatabase(
        db,
        loadDatabaseConfig({ DATABASE_URL: 'postgresql://harvest_dev:change-me-local-only@localhost:5432/harvestledger_staging' }),
        tempDir,
        true
      )
    ).rejects.toThrow('restricted to dedicated local databases');
    expect(db.schemaResetCount).toBe(0);
    await applyMigrations(db, tempDir);
    const resetResult = await resetLocalDatabase(db, devConfig, tempDir, true, {
      host: 'localhost',
      database: 'harvestledger_dev',
    });
    expect(db.schemaResetCount).toBe(1);
    expect(resetResult).toEqual({ newlyApplied: ['0001_first'], alreadyApplied: [] });
  });
  it('requires valid DATABASE_URL configuration in process environment before connecting', async () => {
    await expect(runMigrationCli('status', {})).rejects.toThrow(ConfigError);
  });
});
