import { buildApp } from './app.js';
import { ConfigError, loadDatabaseConfig } from './config/database.js';
import { resolveStartupContext, validationFailureRecord } from './startup-log.js';
/**
 * Reads .env into process.env for local development. Real environment
 * variables win, and a missing file is fine (production sets variables directly).
 */
function loadLocalEnvFile(): void {
  try {
    process.loadEnvFile();
  } catch {
    // No .env file: rely on the process environment.
  }
}
/**
 * Validates configuration BEFORE the server accepts any requests, so a bad
 * setup stops the process immediately with a structured, safe record instead
 * of failing later on the first request that needs the database.
 */
const start = async () => {
  loadLocalEnvFile();
  const context = resolveStartupContext();
  try {
    loadDatabaseConfig(); // validation only: no connection is made yet
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${JSON.stringify(validationFailureRecord(context, err))}\n`);
      process.exitCode = 1;
      return; // nothing is listening, so the process ends with exit code 1
    }
    throw err;
  }
  const app = buildApp({ logger: true });
  app.log.info(
    { environment: context.environment, port: context.port, databaseConfig: 'valid' },
    'Startup configuration validated',
  );
  const host = process.env.HOST || '0.0.0.0';
  try {
    await app.listen({ port: context.port, host });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};
start();