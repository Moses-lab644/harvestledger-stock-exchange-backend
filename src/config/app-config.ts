import { ConfigError, DatabaseConfig, loadDatabaseConfig } from './database.js';
export interface AppConfig {
  environment: string;
  host: string;
  port: number;
  database?: DatabaseConfig;
}
export interface LoadAppConfigOptions {
  requireDatabase?: boolean;
}
const DEFAULT_PORT = 3000;
const MIN_PORT = 1;
const MAX_PORT = 65535;
/**
 * Parses and validates PORT when supplied, defaulting to 3000 only when unset.
 * Rejects malformed, fractional, negative, zero, and out-of-range values with ConfigError.
 */
export function parseHttpPort(rawPort: string | undefined): number {
  if (rawPort === undefined || rawPort.trim() === '') {
    return DEFAULT_PORT;
  }
  const trimmed = rawPort.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new ConfigError(
      'PORT must be a valid integer between 1 and 65535 (fractional, negative, or non-numeric values are not permitted).',
      'PORT',
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < MIN_PORT || parsed > MAX_PORT) {
    throw new ConfigError(
      `PORT must be an integer between ${MIN_PORT} and ${MAX_PORT}.`,
      'PORT',
    );
  }
  return parsed;
}
/**
 * Loads and validates HTTP and database configuration for the composition root
 * and startup entry point before any network listener is opened.
 */
export function loadAppConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: LoadAppConfigOptions = {},
): AppConfig {
  const environment = env.NODE_ENV?.trim() || 'development';
  const port = parseHttpPort(env.PORT);
  if (env.HOST !== undefined && env.HOST.trim() === '') {
    throw new ConfigError('HOST must not be empty when supplied.', 'HOST');
  }
  const host = env.HOST?.trim() || '0.0.0.0';
  const shouldLoadDb = options.requireDatabase ?? Boolean(env.DATABASE_URL?.trim());
  return {
    environment,
    host,
    port,
    ...(shouldLoadDb ? { database: loadDatabaseConfig(env) } : {}),
  };
}
