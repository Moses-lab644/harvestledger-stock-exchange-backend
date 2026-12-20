import {
  ConfigError,
  PostgresConnectionConfig,
  loadPostgresConnectionConfig,
} from './database.js';
export interface SnapshotQualityPolicyConfig {
  maxAgeMinutes: number;
  maxFutureSkewMinutes?: number;
}
export interface AppConfig {
  environment: string;
  host: string;
  port: number;
  database?: PostgresConnectionConfig;
  snapshotPolicy?: SnapshotQualityPolicyConfig;
}
export interface LoadAppConfigOptions {
  requireDatabase?: boolean;
}
const DEFAULT_PORT = 3000;
export const DEFAULT_SNAPSHOT_MAX_AGE_MINUTES = 1440;
export const DEFAULT_SNAPSHOT_FUTURE_SKEW_MINUTES = 5;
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
export function parseSnapshotMaxAgeMinutes(rawValue: string | undefined): number {
  if (rawValue === undefined || rawValue.trim() === '') {
    return DEFAULT_SNAPSHOT_MAX_AGE_MINUTES;
  }
  const trimmed = rawValue.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new ConfigError(
      'SNAPSHOT_MAX_AGE_MINUTES must be a positive integer number of minutes.',
      'SNAPSHOT_MAX_AGE_MINUTES',
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new ConfigError(
      'SNAPSHOT_MAX_AGE_MINUTES must be at least 1 minute.',
      'SNAPSHOT_MAX_AGE_MINUTES',
    );
  }
  return parsed;
}
export function parseSnapshotFutureSkewMinutes(rawValue: string | undefined): number {
  if (rawValue === undefined || rawValue.trim() === '') {
    return DEFAULT_SNAPSHOT_FUTURE_SKEW_MINUTES;
  }
  const trimmed = rawValue.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new ConfigError(
      'SNAPSHOT_FUTURE_SKEW_MINUTES must be a non-negative integer number of minutes.',
      'SNAPSHOT_FUTURE_SKEW_MINUTES',
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ConfigError(
      'SNAPSHOT_FUTURE_SKEW_MINUTES must be 0 or a positive integer number of minutes.',
      'SNAPSHOT_FUTURE_SKEW_MINUTES',
    );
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
  const maxAgeMinutes = parseSnapshotMaxAgeMinutes(env.SNAPSHOT_MAX_AGE_MINUTES);
  const hasExplicitFutureSkew = env.SNAPSHOT_FUTURE_SKEW_MINUTES !== undefined && env.SNAPSHOT_FUTURE_SKEW_MINUTES.trim() !== '';
  const maxFutureSkewMinutes = parseSnapshotFutureSkewMinutes(env.SNAPSHOT_FUTURE_SKEW_MINUTES);
  return {
    environment,
    host,
    port,
    snapshotPolicy: {
      maxAgeMinutes,
      ...(hasExplicitFutureSkew ? { maxFutureSkewMinutes } : {}),
    },
    ...(shouldLoadDb ? { database: loadPostgresConnectionConfig(env) } : {}),
  };
}
