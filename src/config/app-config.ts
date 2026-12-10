import {
  ConfigError,
  PostgresConnectionConfig,
  loadPostgresConnectionConfig,
} from './database.js';
export interface AppConfig {
  environment: string;
  host: string;
  port: number;
  database?: PostgresConnectionConfig;
}
export interface LoadAppConfigOptions {
  requireDatabase?: boolean;
}
const DEFAULT_PORT = 3000;
const MIN_PORT = 1;
const MAX_PORT = 65535;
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
    throw new ConfigError(`PORT must be an integer between ${MIN_PORT} and ${MAX_PORT}.`, 'PORT');
  }
  return parsed;
}
function hasDatabaseEnv(env: NodeJS.ProcessEnv): boolean {
  return Boolean(
    env.DATABASE_URL?.trim() ||
      env.PGHOST?.trim() ||
      env.PGDATABASE?.trim() ||
      env.PGUSER?.trim(),
  );
}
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
  const shouldLoadDb = options.requireDatabase ?? hasDatabaseEnv(env);
  return {
    environment,
    host,
    port,
    ...(shouldLoadDb ? { database: loadPostgresConnectionConfig(env) } : {}),
  };
}