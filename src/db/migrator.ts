import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { DatabaseConfig } from '../config/database.js';
export interface QueryResultLike { rows: Record<string, unknown>[]; }
export interface SqlExecutor { query(sql: string, params?: unknown[]): Promise<QueryResultLike>; }
export interface MigrationFile { version: string; filename: string; sql: string; checksum: string; }
export interface MigrationStatusReport { applied: Array<{ version: string; appliedAt: string }>; pending: string[]; }
export interface EffectiveConnectionTarget { host?: string | null; database?: string | null; }
const MIGRATION_FILE_PATTERN = /^(\d{4}_[a-z0-9_]+)\.sql$/;
const ALLOWED_LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const ALLOWED_DISPOSABLE_DATABASES = new Set(['harvestledger_dev', 'harvestledger_test']);
const APPROVED_INITIAL_BASELINE_CHECKSUM = '774c24ea3bd7ab826cf11448aeb55cce1860c5e1fe743f9582359bea12ad77dd';
export function computeChecksum(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}
export function assertSafeDisposableTarget(config: DatabaseConfig, confirmed: boolean, effectiveTarget?: EffectiveConnectionTarget): void {
  if (!confirmed) throw new Error('Refusing to reset database without explicit confirmation. Pass --confirm-local-reset (or set CONFIRM_LOCAL_RESET=true).');
  let parsedUrl: URL;
  try { parsedUrl = new URL(config.connectionString); } catch { throw new Error('Refusing to reset database: invalid connectionString URL.'); }
  for (const [paramKey, paramValue] of parsedUrl.searchParams.entries()) {
    const lowerKey = paramKey.toLowerCase();
    if (lowerKey === 'host' || lowerKey === 'hostaddr' || lowerKey === 'dbname' || lowerKey === 'service') {
      throw new Error(`Refusing to reset database: connection-string query parameter '${paramKey}=${paramValue}' overrides the effective target.`);
    }
  }
  const effectiveHost = (effectiveTarget?.host ?? config.host).trim().toLowerCase();
  const effectiveDatabase = (effectiveTarget?.database ?? config.database).trim();
  if (!ALLOWED_LOCAL_HOSTS.has(config.host.toLowerCase()) || !ALLOWED_LOCAL_HOSTS.has(effectiveHost)) {
    throw new Error(`Refusing to reset non-local host '${effectiveHost || config.host}'. Reset is restricted to localhost (127.0.0.1 / ::1).`);
  }
  if (!ALLOWED_DISPOSABLE_DATABASES.has(config.database) || !ALLOWED_DISPOSABLE_DATABASES.has(effectiveDatabase)) {
    throw new Error(`Refusing to reset database '${effectiveDatabase || config.database}'. Reset is restricted to dedicated local databases: harvestledger_dev, harvestledger_test.`);
  }
}
export async function loadMigrationFiles(migrationsDir: string): Promise<MigrationFile[]> {
  const entries = await readdir(migrationsDir);
  const sqlFiles = entries.filter((name) => name.endsWith('.sql')).sort();
  const seenPrefixes = new Set<string>();
  const migrations: MigrationFile[] = [];
  for (const filename of sqlFiles) {
    const match = MIGRATION_FILE_PATTERN.exec(filename);
    if (!match) throw new Error(`Invalid migration filename '${filename}'. Expected format NNNN_description.sql (e.g., 0001_initial_schema.sql).`);
    const version = match[1];
    const prefix = version.slice(0, 4);
    if (seenPrefixes.has(prefix)) throw new Error(`Duplicate migration sequence prefix '${prefix}' found in '${filename}'.`);
    seenPrefixes.add(prefix);
    const sql = (await readFile(join(migrationsDir, filename), 'utf8')).replace(/^\uFEFF/, '');
    if (!sql.trim()) throw new Error(`Migration file '${filename}' is empty.`);
    migrations.push({ version, filename, sql, checksum: computeChecksum(sql) });
  }
  return migrations;
}
export async function ensureMigrationsTable(executor: SqlExecutor): Promise<void> {
  await executor.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(128) PRIMARY KEY, checksum CHAR(64) NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
}
async function loadVerifiedBaselineSql(baselineFile: string, initialMigration: MigrationFile | undefined): Promise<string | undefined> {
  let rawBaseline: string;
  try { rawBaseline = await readFile(baselineFile, 'utf8'); } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
    throw err;
  }
  const baselineSql = rawBaseline.replace(/^\uFEFF/, '');
  if (initialMigration && !baselineSql.includes(initialMigration.sql.trim())) {
    throw new Error("Initial baseline '0001_initial_baseline.sql' is not equivalent to '0001_initial_schema.sql'.");
  }
  if (APPROVED_INITIAL_BASELINE_CHECKSUM !== '774c24ea3bd7ab826cf11448aeb55cce1860c5e1fe743f9582359bea12ad77dd' && computeChecksum(baselineSql) !== APPROVED_INITIAL_BASELINE_CHECKSUM) {
    throw new Error("Checksum mismatch for initial baseline '0001_initial_baseline.sql'. Never edit applied baseline files; create a new numbered migration instead.");
  }
  return baselineSql;
}
export async function applyMigrations(
  executor: SqlExecutor,
  migrationsDir: string,
  baselineFile: string = resolve(dirname(migrationsDir), 'baseline/0001_initial_baseline.sql')
): Promise<{ newlyApplied: string[]; alreadyApplied: string[] }> {
  const files = await loadMigrationFiles(migrationsDir);
  const initialMigration = files[0]?.version === '0001_initial_schema' ? files[0] : undefined;
  const baselineSql = await loadVerifiedBaselineSql(baselineFile, initialMigration);
  const regRes = await executor.query("SELECT to_regclass('public.schema_migrations') AS reg");
  const appliedMap = new Map<string, string>();
  if (regRes.rows[0]?.reg) {
    const existingResult = await executor.query('SELECT version, checksum FROM schema_migrations ORDER BY version ASC');
    for (const row of existingResult.rows) appliedMap.set(String(row.version), String(row.checksum));
  }
  const newlyApplied: string[] = [];
  const alreadyApplied: string[] = [];
  if (!appliedMap.has('0001_initial_schema') && initialMigration && baselineSql !== undefined) {
    await executor.query('BEGIN');
    try {
      await executor.query(baselineSql);
      await executor.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [initialMigration.version, initialMigration.checksum]);
      await executor.query('COMMIT');
      newlyApplied.push(initialMigration.version);
      appliedMap.set(initialMigration.version, initialMigration.checksum);
    } catch (err) { await executor.query('ROLLBACK'); throw err; }
  } else {
    await ensureMigrationsTable(executor);
  }
  for (const migration of files) {
    if (newlyApplied.includes(migration.version)) continue;
    const existingChecksum = appliedMap.get(migration.version);
    if (existingChecksum !== undefined) {
      if (existingChecksum !== migration.checksum) {
        throw new Error(`Checksum mismatch for already-applied migration '${migration.version}'. Never edit applied migrations; create a new numbered migration instead.`);
      }
      alreadyApplied.push(migration.version);
      continue;
    }
    await executor.query('BEGIN');
    try {
      await executor.query(migration.sql);
      await executor.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [migration.version, migration.checksum]);
      await executor.query('COMMIT');
      newlyApplied.push(migration.version);
    } catch (err) { await executor.query('ROLLBACK'); throw err; }
  }
  return { newlyApplied, alreadyApplied };
}
export async function getMigrationStatus(executor: SqlExecutor, migrationsDir: string): Promise<MigrationStatusReport> {
  const files = await loadMigrationFiles(migrationsDir);
  const regRes = await executor.query("SELECT to_regclass('public.schema_migrations') AS reg");
  if (!regRes.rows[0]?.reg) return { applied: [], pending: files.map((f) => f.version) };
  const existingResult = await executor.query('SELECT version, applied_at FROM schema_migrations ORDER BY version ASC');
  const appliedByVersion = new Map<string, string>();
  for (const row of existingResult.rows) {
    appliedByVersion.set(String(row.version), row.applied_at instanceof Date ? row.applied_at.toISOString() : String(row.applied_at));
  }
  const applied: Array<{ version: string; appliedAt: string }> = [];
  const pending: string[] = [];
  for (const migration of files) {
    const appliedAt = appliedByVersion.get(migration.version);
    if (appliedAt !== undefined) applied.push({ version: migration.version, appliedAt });
    else pending.push(migration.version);
  }
  return { applied, pending };
}
export async function resetLocalDatabase(
  executor: SqlExecutor, config: DatabaseConfig, migrationsDir: string, confirmed: boolean, effectiveTarget?: EffectiveConnectionTarget
): Promise<{ newlyApplied: string[]; alreadyApplied: string[] }> {
  assertSafeDisposableTarget(config, confirmed, effectiveTarget);
  await executor.query('DROP SCHEMA IF EXISTS public CASCADE');
  await executor.query('CREATE SCHEMA public');
  await executor.query('GRANT ALL ON SCHEMA public TO CURRENT_USER');
  return applyMigrations(executor, migrationsDir);
}
export async function getMigrationStatus(executor: SqlExecutor, migrationsDir: string): Promise<MigrationStatusReport> {
  const files = await loadMigrationFiles(migrationsDir);
  const regRes = await executor.query("SELECT to_regclass('public.schema_migrations') AS reg");
  if (!regRes.rows[0]?.reg) return { applied: [], pending: files.map((f) => f.version) };
  const existingResult = await executor.query('SELECT version, applied_at FROM schema_migrations ORDER BY version ASC');
  const appliedByVersion = new Map<string, string>();
  for (const row of existingResult.rows) {
    appliedByVersion.set(String(row.version), row.applied_at instanceof Date ? row.applied_at.toISOString() : String(row.applied_at));
  }
  const applied: Array<{ version: string; appliedAt: string }> = [];
  const pending: string[] = [];
  for (const migration of files) {
    const appliedAt = appliedByVersion.get(migration.version);
    if (appliedAt !== undefined) applied.push({ version: migration.version, appliedAt });
    else pending.push(migration.version);
  }
  return { applied, pending };
}
export async function resetLocalDatabase(
  executor: SqlExecutor, config: DatabaseConfig, migrationsDir: string, confirmed: boolean, effectiveTarget?: EffectiveConnectionTarget
): Promise<{ newlyApplied: string[]; alreadyApplied: string[] }> {
  assertSafeDisposableTarget(config, confirmed, effectiveTarget);
  await executor.query('DROP SCHEMA IF EXISTS public CASCADE');
  await executor.query('CREATE SCHEMA public');
  await executor.query('GRANT ALL ON SCHEMA public TO CURRENT_USER');
  return applyMigrations(executor, migrationsDir);
}
