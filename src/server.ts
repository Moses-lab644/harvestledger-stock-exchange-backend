import { buildApp } from './app.js';
import {
  ConfigError,
  DatabaseConfig,
  describeDatabaseConfig,
  loadDatabaseConfig,
} from './config/database.js';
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
 * setup stops the process immediately with a clear message instead of failing
 * later on the first request that needs the database.
 */
function loadConfigOrExit(): DatabaseConfig {
  try {
    return loadDatabaseConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`Startup aborted: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}
/**
 * Starts the HTTP server on PORT (default 3000) and HOST (default 0.0.0.0).
 */
const start = async () => {
  loadLocalEnvFile();
  const dbConfig = loadConfigOrExit();
  const app = buildApp({ logger: true });
  app.log.info(`Database configuration OK: ${describeDatabaseConfig(dbConfig)}`);
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  try {
    await app.listen({ port, host });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};
start();