import { Pool, PoolConfig } from 'pg';
import { PostgresConnectionConfig } from '../config/database.js';
export interface PostgresPoolLike {
  query(sql: string, params?: unknown[]): Promise<unknown>;
  end(): Promise<void>;
}
export interface CreatePostgresPoolOptions {
  connectionTimeoutMillis?: number;
  idleTimeoutMillis?: number;
  max?: number;
}
export function createPostgresPool(
  config: PostgresConnectionConfig,
  options: CreatePostgresPoolOptions = {},
): Pool {
  const poolConfig: PoolConfig = {
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    ssl: config.ssl,
    max: options.max ?? 10,
    idleTimeoutMillis: options.idleTimeoutMillis ?? 30_000,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 2_000,
  };
  const pool = new Pool(poolConfig);
  pool.on('error', () => {
    // Idle client errors are surfaced safely on the next query/readiness check.
  });
  return pool;
}