import { resolve } from 'node:path';
import { Client } from 'pg';
import {
  describeDatabaseConfig,
  loadDatabaseConfig,
} from '../config/database.js';
import {
  applyMigrations,
  getMigrationStatus,
  resetLocalDatabase,
} from './migrator.js';
export type MigrationCommand = 'up' | 'status' | 'reset';
export async function runMigrationCli(
  command: MigrationCommand = 'up',
  env: NodeJS.ProcessEnv = process.env,
  migrationsDir: string = resolve(process.cwd(), 'db/migrations'),
  options: { confirmLocalReset?: boolean } = {}
): Promise<void> {
  const config = loadDatabaseConfig(env);
  const targetSummary = describeDatabaseConfig(config);
  const confirmed =
    options.confirmLocalReset === true || env.CONFIRM_LOCAL_RESET === 'true';
  const client = new Client({ connectionString: config.connectionString });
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
        confirmed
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
const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) ===
    resolve(
      new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
    );
if (isMain) {
  const rawCmd = process.argv[2] ?? 'up';
  if (rawCmd !== 'up' && rawCmd !== 'status' && rawCmd !== 'reset') {
    console.error(
      `Unknown migration command '${rawCmd}'. Use 'up', 'status', or 'reset'.`
    );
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
