import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import {
  describeDatabaseConfig,
  loadPostgresConnectionConfig,
} from '../config/database.js';
import { loadEnvFileIfPresent } from '../env-file.js';
import {
  applyMigrations,
  assertSafeDisposableTarget,
  getMigrationStatus,
  resetLocalDatabase,
} from './migrator.js';
export type MigrationCommand = 'up' | 'status' | 'reset';
export function isDirectCliInvocation(
  argv1: string | undefined,
  moduleUrl: string = import.meta.url
): boolean {
  if (!argv1) {
    return false;
  }
  return resolve(argv1) === resolve(fileURLToPath(moduleUrl));
}
export async function runMigrationCli(
  command: MigrationCommand = 'up',
  env: NodeJS.ProcessEnv = process.env,
  migrationsDir: string = resolve(process.cwd(), 'db/migrations'),
  options: { confirmLocalReset?: boolean } = {}
): Promise<void> {
  if (env === process.env) {
    const envFailure = loadEnvFileIfPresent();
    if (envFailure) {
      throw new Error(JSON.stringify(envFailure));
    }
  }
  const config = loadPostgresConnectionConfig(env);
  const confirmed =
    options.confirmLocalReset === true || env.CONFIRM_LOCAL_RESET === 'true';
  if (command === 'reset') {
    assertSafeDisposableTarget(config, confirmed);
  }
  const client = new Client({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    ssl: config.ssl,
  });
  const effectiveTarget = { host: client.host, database: client.database };
  if (command === 'reset') {
    assertSafeDisposableTarget(config, confirmed, effectiveTarget);
  }
  const targetSummary = describeDatabaseConfig(config);
  await client.connect();
  try {
    if (command === 'status') {
      const status = await getMigrationStatus(client, migrationsDir);
      console.log(
        JSON.stringify({
          target: targetSummary,
          appliedCount: status.applied.length,
          pendingCount: status.pending.length,
          applied: status.applied,
          pending: status.pending,
        })
      );
      return;
    }
    if (command === 'reset') {
      const result = await resetLocalDatabase(
        client,
        config,
        migrationsDir,
        confirmed,
        effectiveTarget
      );
      console.log(
        JSON.stringify({
          target: targetSummary,
          reset: true,
          newlyApplied: result.newlyApplied,
        })
      );
      return;
    }
    const result = await applyMigrations(client, migrationsDir);
    console.log(
      JSON.stringify({
        target: targetSummary,
        newlyApplied: result.newlyApplied,
        alreadyApplied: result.alreadyApplied,
      })
    );
  } finally {
    await client.end();
  }
}
if (isDirectCliInvocation(process.argv[1], import.meta.url)) {
  const rawCmd = process.argv[2] ?? 'up';
  if (rawCmd !== 'up' && rawCmd !== 'status' && rawCmd !== 'reset') {
    console.error(`Unknown migration command '${rawCmd}'. Use 'up', 'status', or 'reset'.`);
    process.exit(1);
  }
  const confirmLocalReset = process.argv.includes('--confirm-local-reset');
  runMigrationCli(rawCmd, process.env, resolve(process.cwd(), 'db/migrations'), {
    confirmLocalReset,
  }).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Migration failed: ${message}`);
    process.exit(1);
  });
}
