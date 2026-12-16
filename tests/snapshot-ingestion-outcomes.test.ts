import { resolve } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { FastifyInstance } from 'fastify';
import { Client, Pool } from 'pg';
import { buildApp } from '../src/app.js';
import { loadPostgresConnectionConfig } from '../src/config/database.js';
import { applyMigrations } from '../src/db/migrator.js';
import { loadEnvFileIfPresent } from '../src/env-file.js';
import { createPostgresPool, PostgresPoolLike } from '../src/persistence/postgres-pool.js';
loadEnvFileIfPresent();
async function resolveReachablePostgresUrl(): Promise<string | null> {
  const candidates = [
    process.env.TEST_DATABASE_URL?.trim(),
    process.env.DATABASE_URL?.trim(),
    'postgresql://postgres:postgres@127.0.0.1:5432/postgres',
    'postgresql://postgres:postgres@localhost:5432/postgres',
  ].filter((u): u is string => Boolean(u) && !u.includes('://user:'));
  for (const url of candidates) {
    const client = new Client({ connectionString: url, connectionTimeoutMillis: 1500 });
    try {
      await client.connect();
      await client.query('SELECT 1');
      await client.end();
      return url;
    } catch {
      await client.end().catch(() => {});
    }
  }
  return null;
}
const livePgUrl = await resolveReachablePostgresUrl();
const validSnapshot = {
  sourceMessageId: 'msg_gvp_20261214_401',
  sourceVersion: 'v1',
  supplierId: 'sup_gvp_001',
  warehouseId: 'wh_ndc_014',
  sku: 'sku_tomato_roma_crate',
  unit: 'crates',
  reportedQuantity: 180,
  submittedAt: '2026-12-14T08:00:00Z',
};
const apps: FastifyInstance[] = [];
afterEach(async () => {
  while (apps.length > 0) {
    await apps.pop()!.close();
  }
});
describe('Stock snapshot ingestion workflow state table & failure diagnostics (/api/v1/stock-snapshots)', () => {
  it.skipIf(!livePgUrl)(
    'verifies end-to-end acceptance, sequential and overlapping retries, conflicting reuse, and unknown supplier/product rejections in PostgreSQL',
    async () => {
      const pgConfig = loadPostgresConnectionConfig({ DATABASE_URL: livePgUrl! });
      const rawPool: Pool = createPostgresPool(pgConfig);
      const schemaName = `test_ingest_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const setupClient = await rawPool.connect();
      try {
        await setupClient.query(`CREATE SCHEMA "${schemaName}"`);
        await setupClient.query(`SET search_path TO "${schemaName}"`);
        await applyMigrations(setupClient, resolve('db/migrations'));
      } finally {
        setupClient.release();
      }
      const appPool: PostgresPoolLike & { connect: () => Promise<{ query: (sql: string, params?: unknown[]) => Promise<unknown>; release: () => void }> } = {
        async query(sql: string, params?: unknown[]) {
          const c = await rawPool.connect();
          try {
            await c.query(`SET search_path TO "${schemaName}"`);
            return await c.query(sql, params);
          } finally {
            c.release();
          }
        },
        async connect() {
          const c = await rawPool.connect();
          await c.query(`SET search_path TO "${schemaName}"`);
          return {
            query: (sql: string, params?: unknown[]) => c.query(sql, params),
            release: () => c.release(),
          };
        },
        async end() {},
      };
      try {
        const app = buildApp({ dbPool: appPool, now: () => new Date('2026-12-14T12:00:00Z') });
        apps.push(app);
        const initialRes = (await appPool.query('SELECT COUNT(*)::int AS count FROM stock_snapshots')) as { rows: Array<{ count: number }> };
        const initialCount = Number(initialRes.rows[0].count);
        const createRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_ingest_401' },
          payload: validSnapshot,
        });
        expect(createRes.statusCode).toBe(201);
        const created = createRes.json();
        expect(created).toMatchObject({
          sourceMessageId: validSnapshot.sourceMessageId,
          supplierId: validSnapshot.supplierId,
          sku: validSnapshot.sku,
          reportedQuantity: validSnapshot.reportedQuantity,
          status: 'ACCEPTED_FOR_USE',
          persisted: true,
          persistenceMode: 'POSTGRES',
        });
        const [retry1, retry2] = await Promise.all([
          app.inject({
            method: 'POST',
            url: '/api/v1/stock-snapshots',
            headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_ingest_401' },
            payload: validSnapshot,
          }),
          app.inject({
            method: 'POST',
            url: '/api/v1/stock-snapshots',
            headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_ingest_401' },
            payload: validSnapshot,
          }),
        ]);
        expect(retry1.statusCode).toBe(200);
        expect(retry2.statusCode).toBe(200);
        expect(retry1.json().snapshotId).toBe(created.snapshotId);
        expect(retry2.json().snapshotId).toBe(created.snapshotId);
        const conflictKeyRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_ingest_401' },
          payload: { ...validSnapshot, reportedQuantity: 999 },
        });
        expect(conflictKeyRes.statusCode).toBe(409);
        expect(conflictKeyRes.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
        const dupMsgRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_ingest_401_new_key' },
          payload: validSnapshot,
        });
        expect(dupMsgRes.statusCode).toBe(409);
        expect(dupMsgRes.json().error.code).toBe('CONFLICT');
        const unknownSupplierRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_unknown_sup_401' },
          payload: { ...validSnapshot, sourceMessageId: 'msg_unknown_sup_401', supplierId: 'sup_does_not_exist_999' },
        });
        expect(unknownSupplierRes.statusCode).toBe(422);
        expect(unknownSupplierRes.json().error.code).toBe('UNPROCESSABLE_ENTITY');
        const unknownProductRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_unknown_sku_401' },
          payload: { ...validSnapshot, sourceMessageId: 'msg_unknown_sku_401', sku: 'sku_does_not_exist_999' },
        });
        expect(unknownProductRes.statusCode).toBe(422);
        expect(unknownProductRes.json().error.code).toBe('UNPROCESSABLE_ENTITY');
        const afterRes = (await appPool.query('SELECT COUNT(*)::int AS count FROM stock_snapshots')) as { rows: Array<{ count: number }> };
        expect(Number(afterRes.rows[0].count)).toBe(initialCount + 1);
      } finally {
        const cleanupClient = await rawPool.connect().catch(() => null);
        if (cleanupClient) {
          await cleanupClient.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => {});
          cleanupClient.release();
        }
        await rawPool.end();
      }
    },
  );
  it('returns a generic 500 response on unexpected database failures while recording operation name and non-sensitive diagnostics', async () => {
    const logs: Array<Record<string, unknown>> = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
          if (line.trim()) logs.push(JSON.parse(line) as Record<string, unknown>);
        }
        callback();
      },
    });
    const crashingDbPool: PostgresPoolLike = {
      async query(sql: string) {
        if (sql.includes('INSERT INTO stock_snapshots')) {
          const err = Object.assign(
            new Error('terminating connection due to administrator command at postgresql://dbadmin:topsecret@db.internal:5432/harvestledger'),
            { code: '57P01' },
          );
          throw err;
        }
        return { rows: [] };
      },
      async end() {},
    };
    const app = buildApp({ dbPool: crashingDbPool, logger: { stream } });
    apps.push(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'idem_db_crash_secret_401',
        'x-request-id': 'req-db-crash-401',
      },
      payload: validSnapshot,
    });
    expect(res.statusCode).toBe(500);
    expect(res.headers['x-request-id']).toBe('req-db-crash-401');
    expect(res.json()).toEqual({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Internal Server Error',
      },
    });
    expect(res.body).not.toContain('57P01');
    expect(res.body).not.toContain('topsecret');
    expect(res.body).not.toContain('PostgresExchangePersistence');
    expect(res.body).not.toContain('idem_db_crash_secret_401');
    const errorLog = logs.find((l) => l.requestId === 'req-db-crash-401' && l.errorCode === 'INTERNAL_SERVER_ERROR');
    expect(errorLog).toMatchObject({
      requestId: 'req-db-crash-401',
      method: 'POST',
      route: '/api/v1/stock-snapshots',
      statusCode: 500,
      errorCode: 'INTERNAL_SERVER_ERROR',
      operation: 'PostgresExchangePersistence.persistSnapshot',
      pgCode: '57P01',
      diagnosticDetail: 'Unexpected database failure (SQLSTATE 57P01)',
    });
    expect(JSON.stringify(logs)).not.toContain('topsecret');
    expect(JSON.stringify(logs)).not.toContain('idem_db_crash_secret_401');
  });
  it('returns a generic 500 response when pool.connect() fails while recording operation name and request correlation context', async () => {
    const logs: Array<Record<string, unknown>> = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
          if (line.trim()) logs.push(JSON.parse(line) as Record<string, unknown>);
        }
        callback();
      },
    });
    const failingConnectPool: PostgresPoolLike & { connect: () => Promise<never> } = {
      async query() {
        return { rows: [] };
      },
      async connect() {
        throw Object.assign(
          new Error('connect ECONNREFUSED 10.0.1.42:5432 with password=supersecret'),
          { code: 'ECONNREFUSED' },
        );
      },
      async end() {},
    };
    const app = buildApp({ dbPool: failingConnectPool, logger: { stream } });
    apps.push(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'idem_conn_fail_401',
        'x-request-id': 'req-conn-fail-401',
      },
      payload: {
        ...validSnapshot,
        sourceMessageId: 'SENSITIVE_CLIENT_MARKER_999',
        supplierId: 'SENSITIVE_SUPPLIER_MARKER_888',
      },
    });
    expect(res.statusCode).toBe(500);
    expect(res.headers['x-request-id']).toBe('req-conn-fail-401');
    expect(res.json()).toEqual({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Internal Server Error',
      },
    });
    expect(res.body).not.toContain('ECONNREFUSED');
    expect(res.body).not.toContain('supersecret');
    expect(res.body).not.toContain('10.0.1.42');
    expect(res.body).not.toContain('SENSITIVE_CLIENT_MARKER_999');
    const errorLog = logs.find((l) => l.requestId === 'req-conn-fail-401' && l.errorCode === 'INTERNAL_SERVER_ERROR');
    expect(errorLog).toMatchObject({
      requestId: 'req-conn-fail-401',
      method: 'POST',
      route: '/api/v1/stock-snapshots',
      statusCode: 500,
      errorCode: 'INTERNAL_SERVER_ERROR',
      operation: 'PostgresExchangePersistence.persistSnapshot',
    });
    expect(JSON.stringify(logs)).not.toContain('supersecret');
    expect(JSON.stringify(logs)).not.toContain('SENSITIVE_CLIENT_MARKER_999');
    expect(JSON.stringify(logs)).not.toContain('SENSITIVE_SUPPLIER_MARKER_888');
  });
});