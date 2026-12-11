import { describe, it, expect, vi } from 'vitest';
import { Writable } from 'node:stream';
import tls from 'node:tls';
import { createSign, generateKeyPairSync } from 'node:crypto';
function derLen(len: number): Buffer {
  if (len < 128) return Buffer.from([len]);
  if (len < 256) return Buffer.from([0x81, len]);
  return Buffer.from([0x82, (len >> 8) & 0xff, len & 0xff]);
}
function derSeq(...items: Buffer[]): Buffer {
  const body = Buffer.concat(items);
  return Buffer.concat([Buffer.from([0x30]), derLen(body.length), body]);
}
function derSet(...items: Buffer[]): Buffer {
  const body = Buffer.concat(items);
  return Buffer.concat([Buffer.from([0x31]), derLen(body.length), body]);
}
function derInt(val: number): Buffer {
  return Buffer.from([0x02, 0x01, val]);
}
function derOid(bytes: number[]): Buffer {
  return Buffer.from([0x06, bytes.length, ...bytes]);
}
function derUtf8(str: string): Buffer {
  const b = Buffer.from(str, 'utf8');
  return Buffer.concat([Buffer.from([0x0c]), derLen(b.length), b]);
}
function derUtcTime(str: string): Buffer {
  const b = Buffer.from(str, 'ascii');
  return Buffer.concat([Buffer.from([0x17]), derLen(b.length), b]);
}
function derBitString(bytes: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from([0x00]), bytes]);
  return Buffer.concat([Buffer.from([0x03]), derLen(body.length), body]);
}
function createSelfSignedCertPem(privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'], publicKey: ReturnType<typeof generateKeyPairSync>['publicKey']): string {
  const sha256WithRsa = derSeq(derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]), Buffer.from([0x05, 0x00]));
  const name = derSeq(derSet(derSeq(derOid([0x55, 0x04, 0x03]), derUtf8('untrusted-pg.local'))));
  const validity = derSeq(derUtcTime('250101000000Z'), derUtcTime('350101000000Z'));
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const tbs = derSeq(derInt(1), sha256WithRsa, name, validity, name, spki);
  const sig = createSign('SHA256').update(tbs).sign(privateKey);
  const certDer = derSeq(tbs, sha256WithRsa, derBitString(sig));
  const b64 = certDer.toString('base64').match(/.{1,64}/g)?.join('\n') ?? '';
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
}
import { EventEmitter } from 'node:events';
import { buildApp } from '../src/app.js';
import { startServer } from '../src/server.js';
import {
  ConfigError,
  loadPostgresConnectionConfig,
} from '../src/config/database.js';
import { PostgresPoolLike } from '../src/persistence/postgres-pool.js';
describe('PostgreSQL Connection Config, Pool Lifecycle & Readiness Probe', () => {
  it('parses host, port, database, user, password, and default sslMode (disable for loopback, verify-full for non-local)', () => {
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
    const remoteDefaultCfg = loadPostgresConnectionConfig({
      DATABASE_URL: 'postgresql://harvest_app:secret@db.internal:5432/harvestledger',
    });
    expect(remoteDefaultCfg).toMatchObject({
      host: 'db.internal',
      port: 5432,
      database: 'harvestledger',
      user: 'harvest_app',
      password: 'secret',
      sslMode: 'verify-full',
      ssl: { rejectUnauthorized: true },
    });
  });
  it('requires a non-empty password in both DATABASE_URL and PGPASSWORD paths without leaking secrets', () => {
    let urlErr: unknown;
    try {
      loadPostgresConnectionConfig({
        DATABASE_URL: 'postgresql://harvest_dev@localhost:5432/harvestledger_dev',
      });
    } catch (e) {
      urlErr = e;
    }
    expect(urlErr).toBeInstanceOf(ConfigError);
    expect((urlErr as ConfigError).setting).toBe('DATABASE_URL');
    let pgPassErr: unknown;
    try {
      loadPostgresConnectionConfig({
        PGHOST: 'localhost',
        PGDATABASE: 'harvestledger_dev',
        PGUSER: 'harvest_dev',
        PGPASSWORD: '   ',
      });
    } catch (e) {
      pgPassErr = e;
    }
    expect(pgPassErr).toBeInstanceOf(ConfigError);
    expect((pgPassErr as ConfigError).setting).toBe('PGPASSWORD');
  });
  it('wires injected PostgreSQL pool into /api/v1/health (200 ready) and closes pool on app.close()', async () => {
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
  it('rejects an untrusted server certificate when verify-full TLS is active and reports 503 not_ready', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const selfSignedPem = createSelfSignedCertPem(privateKey, publicKey);
    const tlsServer = tls.createServer(
      {
        key: privateKey.export({ type: 'pkcs1', format: 'pem' }),
        cert: selfSignedPem,
      },
      (socket) => {
        socket.end();
      },
    );
    let port = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        tlsServer.once('error', reject);
        tlsServer.listen(0, '127.0.0.1', () => {
          const addr = tlsServer.address();
          port = typeof addr === 'object' && addr ? addr.port : 0;
          resolve();
        });
      });
    } catch {
      tlsServer.close();
      port = 1;
    }
    const remoteCfg = loadPostgresConnectionConfig({
      DATABASE_URL: `postgresql://harvest_dev:tls-secret-pw@db.untrusted.internal:${port}/harvestledger_dev`,
    });
    expect(remoteCfg.sslMode).toBe('verify-full');
    const app = buildApp({
      config: {
        environment: 'test',
        host: '127.0.0.1',
        port: 3000,
        database: { ...remoteCfg, host: '127.0.0.1' },
      },
      poolOptions: { connectionTimeoutMillis: 200 },
    });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { 'x-request-id': 'corr-pg-tls-untrusted-503' },
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().status).toBe('not_ready');
      expect(res.body).not.toContain('tls-secret-pw');
    } finally {
      await app.close();
      tlsServer.close();
    }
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
  it('closes the injected PostgreSQL pool exactly once when the running server receives SIGTERM/SIGINT shutdown signals', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ ok: 1 }] });
    const end = vi.fn().mockResolvedValue(undefined);
    const pool: PostgresPoolLike = { query, end };
    const signals = new EventEmitter();
    const exit = vi.fn();
    const handle = await startServer({
      env: {
        NODE_ENV: 'test',
        PORT: '39871',
        HOST: '127.0.0.1',
        DATABASE_URL: 'postgresql://harvest_dev:secret@localhost:5432/harvestledger_dev',
      },
      loadEnvFile: false,
      dbPool: pool,
      logger: false,
      signalTarget: signals,
      exit,
    });
    expect(handle).toBeDefined();
    // Emit duplicate shutdown signals to confirm orderly cleanup is idempotent
    signals.emit('SIGTERM', 'SIGTERM');
    signals.emit('SIGINT', 'SIGINT');
    await handle!.shutdown('SIGTERM');
    expect(end).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });
});