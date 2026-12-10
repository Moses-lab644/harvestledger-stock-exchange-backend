export interface DatabaseConfig {
  connectionString: string;
  host: string;
  port: number;
  database: string;
  user: string;
}
export type PostgresSslMode = 'disable' | 'prefer' | 'require' | 'verify-ca' | 'verify-full';
export interface PostgresConnectionConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  sslMode: PostgresSslMode;
  ssl: false | { rejectUnauthorized: boolean };
  connectionString: string;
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
const VALID_SSL_MODES = new Set<PostgresSslMode>([
  'disable',
  'prefer',
  'require',
  'verify-ca',
  'verify-full',
]);
const fail = (message: string, setting: string = SETTING): ConfigError =>
  new ConfigError(message, setting);
function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}
function resolveSslOption(
  sslMode: PostgresSslMode,
): false | { rejectUnauthorized: boolean } {
  if (sslMode === 'disable') {
    return false;
  }
  if (sslMode === 'prefer' || sslMode === 'require') {
    return { rejectUnauthorized: false };
  }
  return { rejectUnauthorized: true };
}
function parseSslMode(rawSslMode: string | undefined, host: string): PostgresSslMode {
  if (!rawSslMode || rawSslMode.trim() === '') {
    return isLoopbackHost(host) ? 'disable' : 'verify-full';
  }
  const normalized = rawSslMode.trim().toLowerCase() as PostgresSslMode;
  if (!VALID_SSL_MODES.has(normalized)) {
    throw fail(
      'Invalid PGSSLMODE. Expected one of: disable, prefer, require, verify-ca, verify-full.',
      'PGSSLMODE',
    );
  }
  return normalized;
}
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
export function loadPostgresConnectionConfig(
  env: NodeJS.ProcessEnv = process.env,
): PostgresConnectionConfig {
  const rawUrl = env.DATABASE_URL?.trim();
  if (rawUrl) {
    const base = loadDatabaseConfig(env);
    const parsedUrl = new URL(rawUrl);
    let password = '';
    try {
      password = decodeURIComponent(parsedUrl.password);
    } catch {
      throw fail('DATABASE_URL contains malformed percent-encoding in credentials.');
    }
    if (!password || password.trim() === '') {
      throw fail(
        'DATABASE_URL must include a non-empty password for PostgreSQL authentication.',
        'DATABASE_URL',
      );
    }
    const rawSsl = parsedUrl.searchParams.get('sslmode') ?? env.PGSSLMODE;
    const sslMode = parseSslMode(rawSsl, base.host);
    return {
      host: base.host,
      port: base.port,
      database: base.database,
      user: base.user,
      password,
      sslMode,
      ssl: resolveSslOption(sslMode),
      connectionString: base.connectionString,
    };
  }
  const host = env.PGHOST?.trim();
  const database = env.PGDATABASE?.trim();
  const user = env.PGUSER?.trim();
  if (!host || !database || !user) {
    throw fail(
      'Missing required PostgreSQL configuration. Supply DATABASE_URL or PGHOST, PGDATABASE, and PGUSER.',
    );
  }
  const password = env.PGPASSWORD ?? '';
  if (!password || password.trim() === '') {
    throw fail(
      'Missing required setting PGPASSWORD. Supply a non-empty password for PostgreSQL authentication.',
      'PGPASSWORD',
    );
  }
  const rawPort = env.PGPORT?.trim();
  const port = rawPort ? Number(rawPort) : 5432;
  if (!rawPort || /^\d+$/.test(rawPort)) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw fail('PGPORT must be an integer between 1 and 65535.', 'PGPORT');
    }
  } else {
    throw fail('PGPORT must be an integer between 1 and 65535.', 'PGPORT');
  }
  const sslMode = parseSslMode(env.PGSSLMODE, host);
  const connectionString = `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(database)}?sslmode=${sslMode}`;
  return {
    host,
    port,
    database,
    user,
    password,
    sslMode,
    ssl: resolveSslOption(sslMode),
    connectionString,
  };
}
export function describeDatabaseConfig(
  config: Pick<DatabaseConfig, 'user' | 'host' | 'port' | 'database'>,
): string {
  return `${config.user}@${config.host}:${config.port}/${config.database}`;
}