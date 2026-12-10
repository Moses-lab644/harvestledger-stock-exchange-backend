import { describe, it, expect, vi } from 'vitest';
import { Writable } from 'node:stream';
import { buildApp } from '../src/app.js';
import {
  ConfigError,
  loadPostgresConnectionConfig,
} from '../src/config/database.js';
import { PostgresPoolLike } from '../src/persistence/postgres-pool.js';
describe('PostgreSQL Connection Config, Pool Lifecycle & Readiness Probe', () => {
  it('parses host, port, database, user, password, and sslMode from DATABASE_URL and PGSSLMODE', () => {
    const localCfg = loadPostgresConnectionConfig({
      DATABASE_URL: 'postgresql://harvest_dev:p%40ssw0rd@localhost:5432/harvestledger_dev',
    });
    expect(localCfg).toMatchObject({
      host: 'localhost',
      port: 5432,
      database: 'harvestledger_dev',
      user: 'harvest_dev',
      password: 'p@ssw0rd',
      sslMode: 'disable',
      ssl: false,
    });
    const tlsCfg = loadPostgresConnectionConfig({
      DATABASE_URL: 'postgresql://harvest_app:secret@db.internal:5432/harvestledger?sslmode=verify-full',
    });
    expect(tlsCfg).toMatchObject({
      host: 'db.internal',
      port: 5432,
      database: 'harvestledger',
      user: 'harvest_app',
      password: 'secret',
      sslMode: 'verify-full',
      ssl: { rejectUnauthorized: true },
    });
  });
  it('supports discrete PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD/PGSSLMODE variables and rejects invalid sslMode without leaking password', () => {
    const discrete = loadPostgresConnectionConfig({
      PGHOST: '127.0.0.1',
      PGPORT: '5433',
      PGDATABASE: 'harvestledger_dev',
      PGUSER: 'harvest_dev',
      PGPASSWORD: 'ultra-secret-password',
      PGSSLMODE: 'require',
    });
    expect(discrete).toMatchObject({
      host: '127.0.0.1',
      port: 5433,
      database: 'harvestledger_dev',
      user: 'harvest_dev',
      password: 'ultra-secret-password',
      sslMode: 'require',
      ssl: { rejectUnauthorized: false },
    });
    let err: unknown;
    try {
      loadPostgresConnectionConfig({
        DATABASE_URL: 'postgresql://harvest_dev:ultra-secret-password@localhost:5432/harvestledger_dev',
        PGSSLMODE: 'invalid-mode',
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).setting).toBe('PGSSLMODE');
    expect((err as Error).message).not.toContain('ultra-secret-password');
  });  it('wires injected PostgreSQL pool into /api/v1/health (200 ready) and closes pool on app.close()', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ ok: 1 }] });
    const end = vi.fn().mockResolvedValue(undefined);
    const pool: PostgresPoolLike = { query, end };
    const app = buildApp({ dbPool: pool });
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { 'x-request-id': 'corr-pg-ready-200' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-request-id']).toBe('corr-pg-ready-200');
    expect(res.json()).toMatchObject({
      status: 'ok',
      apiVersion: 'v1',
      requestId: 'corr-pg-ready-200',
      liveness: { status: 'alive' },
      readiness: {
        status: 'ready',
        httpReady: true,
        databaseChecked: true,
        reason: 'PostgreSQL connectivity verified',
      },
    });
    expect(query).toHaveBeenCalledWith('SELECT 1 AS ok');
    await app.close();
    expect(end).toHaveBeenCalledTimes(1);
  });
  it('diagnoses an intentionally unreachable local PostgreSQL config with 503, correlation ID, and redacted structured logs', async () => {
    const logs: Array<Record<string, unknown>> = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
          if (line.trim()) {
            logs.push(JSON.parse(line) as Record<string, unknown>);
          }
        }
        callback();
      },
    });
    const badConfig = loadPostgresConnectionConfig({
      DATABASE_URL: 'postgresql://harvest_dev:do-not-leak-pw@127.0.0.1:1/harvestledger_dev',
      PGSSLMODE: 'disable',
    });
    const app = buildApp({
      logger: { stream },
      config: {
        environment: 'test',
        host: '127.0.0.1',
        port: 3000,
        database: badConfig,
      },
      poolOptions: { connectionTimeoutMillis: 150 },
    });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { 'x-request-id': 'corr-pg-invalid-503' },
      });
      expect(res.statusCode).toBe(503);
      expect(res.headers['x-request-id']).toBe('corr-pg-invalid-503');
      expect(res.json()).toMatchObject({
        status: 'not_ready',
        apiVersion: 'v1',
        requestId: 'corr-pg-invalid-503',
        liveness: { status: 'alive' },
        readiness: {
          status: 'not_ready',
          httpReady: true,
          databaseChecked: true,
          reason: 'Persistence dependency is currently unreachable',
        },
      });
      expect(res.body).not.toContain('do-not-leak-pw');
      const diagLog = logs.find(
        (entry) =>
          entry.requestId === 'corr-pg-invalid-503' &&
          entry.readinessStatus === 'not_ready',
      );
      expect(diagLog).toMatchObject({
        requestId: 'corr-pg-invalid-503',
        statusCode: 503,
        livenessStatus: 'alive',
        readinessStatus: 'not_ready',
      });
      expect(typeof diagLog?.diagnosticDetail).toBe('string');
      expect(JSON.stringify(diagLog)).not.toContain('do-not-leak-pw');
    } finally {
      await app.close();
    }
  });
});
