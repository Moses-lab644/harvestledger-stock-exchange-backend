export interface DatabaseConfig {
  connectionString: string;
  host: string;
  port: number;
  database: string;
  user: string;
}
export class ConfigError extends Error {
  /** Name of the setting that is missing or invalid (never its value). */
  readonly setting: string | undefined;
  constructor(message: string, setting?: string) {
    super(message);
    this.name = 'ConfigError';
    this.setting = setting;
  }
}
const SETTING = 'DATABASE_URL';
const EXPECTED = 'Expected postgresql://USER:PASSWORD@HOST:PORT/DATABASE.';
const fail = (message: string): ConfigError => new ConfigError(message, SETTING);
/**
 * Reads database settings from the given environment. It never connects, and
 * it is not called on import: startup code decides when to load the config.
 * Error messages never include the raw DATABASE_URL, which holds a password.
 */
export function loadDatabaseConfig(
  env: NodeJS.ProcessEnv = process.env,
): DatabaseConfig {
  const raw = env.DATABASE_URL?.trim();
  if (!raw) {
    throw fail(
      'Missing required setting DATABASE_URL. Copy .env.example to .env and set it (see docs/local-setup.md).',
    );
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw fail(`DATABASE_URL is not a valid URL. ${EXPECTED}`);
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw fail(`DATABASE_URL must use the postgresql:// scheme. ${EXPECTED}`);
  }
  let database: string;
  let user: string;
  try {
    database = decodeURIComponent(url.pathname.replace(/^\//, ''));
    user = decodeURIComponent(url.username);
  } catch {
    throw fail(
      `DATABASE_URL contains malformed percent-encoding in the user or database name. ${EXPECTED}`,
    );
  }
  if (!url.hostname || !user || !database) {
    throw fail(`DATABASE_URL must include a user, host and database name. ${EXPECTED}`);
  }
  const port = url.port ? Number(url.port) : 5432;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw fail(`DATABASE_URL has an invalid port. Use a port between 1 and 65535. ${EXPECTED}`);
  }
  return {
    connectionString: raw,
    host: url.hostname,
    port,
    database,
    user,
  };
}
/** Safe to log: never includes the password. */
export function describeDatabaseConfig(config: DatabaseConfig): string {
  return `${config.user}@${config.host}:${config.port}/${config.database}`;
}