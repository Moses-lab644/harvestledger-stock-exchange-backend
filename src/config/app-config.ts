import { DatabaseConfig, loadDatabaseConfig } from './database.js';
import { resolveStartupContext } from '../startup-log.js';
export interface AppConfig {
  environment: string;
  host: string;
  port: number;
  database?: DatabaseConfig;
}
export interface LoadAppConfigOptions {
  requireDatabase?: boolean;
}
/**
 * Loads HTTP and database configuration for the composition root and startup entry point.
 */
export function loadAppConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: LoadAppConfigOptions = {},
): AppConfig {
  const startup = resolveStartupContext(env);
  const host = env.HOST?.trim() || '0.0.0.0';
  const shouldLoadDb = options.requireDatabase ?? Boolean(env.DATABASE_URL?.trim());
  return {
    environment: startup.environment,
    host,
    port: startup.port,
    ...(shouldLoadDb ? { database: loadDatabaseConfig(env) } : {}),
  };
}
