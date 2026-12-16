import { resolve } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { FastifyInstance } from 'fastify';
import { Client, Pool } from 'pg';
import { buildApp } from '../src/app.js';
import { loadPostgresConnectionConfig } from '../src/config/database.js';
import { applyMigrations } from '../src/db/migrator.js';
import { loadEnvFileIfPresent } from '../src/env-file.js';
import { IdempotencyKeyReusedAppError, ValidationAppError } from '../src/errors/app-error.js';
import { PlaceholderExchangePersistence, StoredStockSnapshotRecord } from '../src/persistence/exchange-repository.js';
import { createPostgresPool, PostgresPoolLike } from '../src/persistence/postgres-pool.js';
import { ExchangeApplicationService } from '../src/services/exchange-service.js';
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
/**
 * Repeatable synthetic supply-chain fixture (Green Valley Produce -> Northside Distribution Centre).
 * Uses only seeded synthetic identifiers; never references real suppliers or warehouses.
 */
function buildSyntheticSnapshotFixture() {
  return {
    idempotencyKey: 'idem_gvp_20261214_501',
    validPayload: {
      sourceMessageId: 'msg_gvp_20261214_501',
      sourceVersion: 'v1',
      supplierId: 'sup_gvp_001',
      warehouseId: 'wh_ndc_014',
      sku: 'sku_tomato_roma_crate',
      unit: 'crates',
      reportedQuantity: 240,
      submittedAt: '2026-12-14T09:00:00Z',
    },
    blankMessageIdPayload: {
      sourceMessageId: '   ',
      sourceVersion: 'v1',
      supplierId: 'sup_gvp_001',
      warehouseId: 'wh_ndc_014',
      sku: 'sku_tomato_roma_crate',
      unit: 'crates',
      reportedQuantity: 240,
      submittedAt: '2026-12-14T09:00:00Z',
    },
    negativeQuantityPayload: {
      sourceMessageId: 'msg_gvp_20261214_501_neg',
      sourceVersion: 'v1',
      supplierId: 'sup_gvp_001',
      warehouseId: 'wh_ndc_014',
      sku: 'sku_tomato_roma_crate',
      unit: 'crates',
      reportedQuantity: -1,
      submittedAt: '2026-12-14T09:00:00Z',
    },
    malformedTimestampPayload: {
      sourceMessageId: 'msg_gvp_20261214_501_bad_ts',
      sourceVersion: 'v1',
      supplierId: 'sup_gvp_001',
      warehouseId: 'wh_ndc_014',
      sku: 'sku_tomato_roma_crate',
      unit: 'crates',
      reportedQuantity: 240,
      submittedAt: 'not-a-valid-rfc3339-timestamp',
    },
    unknownReferencePayload: {
      sourceMessageId: 'msg_gvp_20261214_501_unknown',
      sourceVersion: 'v1',
      supplierId: 'sup_unknown_synthetic_999',
      warehouseId: 'wh_ndc_014',
      sku: 'sku_tomato_roma_crate',
      unit: 'crates',
      reportedQuantity: 240,
      submittedAt: '2026-12-14T09:00:00Z',
    },
  };
}
const apps: FastifyInstance[] = [];
afterEach(async () => {
  while (apps.length > 0) {
    await apps.pop()!.close();
  }
});
describe('v1 Stock Snapshot Retry Safety, Timeout Recovery & Contract Verification', () => {
  it('enforces snapshot acceptance and duplicate decision rules in isolation without HTTP or PostgreSQL', async () => {
    const fixture = buildSyntheticSnapshotFixture();
    let saveCalls = 0;
    const service = new ExchangeApplicationService({
      snapshots: {
        async saveSnapshot(input): Promise<StoredStockSnapshotRecord> {
          saveCalls += 1;
          return {
            snapshotId: `snap_unit_${saveCalls}`,
            sourceMessageId: input.sourceMessageId,
            sourceVersion: input.sourceVersion,
            supplierId: input.supplierId,
            warehouseId: input.warehouseId,
            sku: input.sku,
            unit: input.unit,
            reportedQuantity: input.reportedQuantity,
            submittedAt: input.submittedAt,
            status: 'ACCEPTED_FOR_USE',
            persisted: true,
            persistenceMode: 'POSTGRES',
            createdAt: '2026-12-14T09:00:01Z',
          };
        },
      },
      receipts: new PlaceholderExchangePersistence().receipts,
    });
    await expect(
      service.acceptStockSnapshot({ ...fixture.validPayload, idempotencyKey: '   ' }),
    ).rejects.toBeInstanceOf(ValidationAppError);
    expect(saveCalls).toBe(0);
    const first = await service.acceptStockSnapshot({
      ...fixture.validPayload,
      idempotencyKey: fixture.idempotencyKey,
    });
    expect(first.replayed).toBe(false);
    expect(first.record.snapshotId).toBe('snap_unit_1');
    expect(first.record.status).toBe('ACCEPTED_FOR_USE');
    expect(saveCalls).toBe(1);
    const retry = await service.acceptStockSnapshot({
      ...fixture.validPayload,
      idempotencyKey: fixture.idempotencyKey,
    });
    expect(retry.replayed).toBe(true);
    expect(retry.record.snapshotId).toBe('snap_unit_1');
    expect(saveCalls).toBe(1);
    await expect(
      service.acceptStockSnapshot({
        ...fixture.validPayload,
        reportedQuantity: 225,
        idempotencyKey: fixture.idempotencyKey,
      }),
    ).rejects.toBeInstanceOf(IdempotencyKeyReusedAppError);
    expect(saveCalls).toBe(1);
  });
  it.skipIf(!livePgUrl)(
    'diagnoses timeout-after-commit retry safety, enforces contract boundaries, and preserves immutable history on supplier corrections in PostgreSQL',
    async () => {
      const fixture = buildSyntheticSnapshotFixture();
      const pgConfig = loadPostgresConnectionConfig({ DATABASE_URL: livePgUrl! });
      const rawPool: Pool = createPostgresPool(pgConfig);
      const schemaName = `test_v1_retry_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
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
        const initialCountRes = (await appPool.query('SELECT COUNT(*)::int AS count FROM stock_snapshots')) as { rows: Array<{ count: number }> };
        const initialCount = Number(initialCountRes.rows[0].count);
        // 1. Contract boundary: each invalid input case is tested independently (one field changed at a time) with zero DB writes
        const missingKeyRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json' },
          payload: fixture.validPayload,
        });
        expect(missingKeyRes.statusCode).toBe(400);
        expect(missingKeyRes.json().error.code).toBe('VALIDATION_ERROR');
        const blankMsgRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_blank_msg_501' },
          payload: fixture.blankMessageIdPayload,
        });
        expect(blankMsgRes.statusCode).toBe(400);
        expect(blankMsgRes.json().error.code).toBe('VALIDATION_ERROR');
        const negativeQtyRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_neg_qty_501' },
          payload: fixture.negativeQuantityPayload,
        });
        expect(negativeQtyRes.statusCode).toBe(400);
        expect(negativeQtyRes.json().error.code).toBe('VALIDATION_ERROR');
        const malformedTsRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_bad_ts_501' },
          payload: fixture.malformedTimestampPayload,
        });
        expect(malformedTsRes.statusCode).toBe(400);
        expect(malformedTsRes.json().error.code).toBe('VALIDATION_ERROR');
        const unknownRefRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_unknown_501' },
          payload: fixture.unknownReferencePayload,
        });
        expect(unknownRefRes.statusCode).toBe(422);
        expect(unknownRefRes.json().error.code).toBe('UNPROCESSABLE_ENTITY');
        const afterRejectedCountRes = (await appPool.query('SELECT COUNT(*)::int AS count FROM stock_snapshots')) as { rows: Array<{ count: number }> };
        expect(Number(afterRejectedCountRes.rows[0].count)).toBe(initialCount);
        // 2. Realistic fault diagnosis: initial request commits in PostgreSQL, client times out before reading response, and retries
        const committedInitialRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': fixture.idempotencyKey },
          payload: fixture.validPayload,
        });
        expect(committedInitialRes.statusCode).toBe(201);
        const acceptedSnapshot = committedInitialRes.json();
        expect(acceptedSnapshot).toMatchObject({
          sourceMessageId: 'msg_gvp_20261214_501',
          supplierId: 'sup_gvp_001',
          warehouseId: 'wh_ndc_014',
          sku: 'sku_tomato_roma_crate',
          reportedQuantity: 240,
          status: 'ACCEPTED_FOR_USE',
          persisted: true,
          persistenceMode: 'POSTGRES',
        });
        // Client retries after timeout with identical Idempotency-Key and payload -> 200 OK, same snapshotId, no duplicate row
        const timeoutRetryRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': fixture.idempotencyKey },
          payload: fixture.validPayload,
        });
        expect(timeoutRetryRes.statusCode).toBe(200);
        expect(timeoutRetryRes.json()).toEqual(acceptedSnapshot);
        const afterRetryCountRes = (await appPool.query('SELECT COUNT(*)::int AS count FROM stock_snapshots')) as { rows: Array<{ count: number }> };
        expect(Number(afterRetryCountRes.rows[0].count)).toBe(initialCount + 1);        // 3. Correction limitation & explicit append-only / next-version decision:
        //    Supplier discovers 240 crates should be 225 crates. Reusing the original Idempotency-Key (409 IDEMPOTENCY_KEY_REUSED)
        //    or reusing the original sourceMessageId under a new key (409 CONFLICT) is rejected rather than silently overwriting history.
        const correctedPayloadSameMsg = { ...fixture.validPayload, reportedQuantity: 225 };
        const correctionSameKeyRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': fixture.idempotencyKey },
          payload: correctedPayloadSameMsg,
        });
        expect(correctionSameKeyRes.statusCode).toBe(409);
        expect(correctionSameKeyRes.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
        const correctionNewKeySameMsgRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_gvp_20261214_501_corr1' },
          payload: correctedPayloadSameMsg,
        });
        expect(correctionNewKeySameMsgRes.statusCode).toBe(409);
        expect(correctionNewKeySameMsgRes.json().error.code).toBe('CONFLICT');
        // Explicit v1 operational correction path (new sourceMessageId + new Idempotency-Key) preserves both records without overwriting history
        const explicitCorrectionRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_gvp_20261214_501_corr1' },
          payload: {
            ...fixture.validPayload,
            sourceMessageId: 'msg_gvp_20261214_501_corr1',
            reportedQuantity: 225,
          },
        });
        expect(explicitCorrectionRes.statusCode).toBe(201);
        const correctionRecord = explicitCorrectionRes.json();
        expect(correctionRecord.snapshotId).not.toBe(acceptedSnapshot.snapshotId);
        expect(correctionRecord.reportedQuantity).toBe(225);
        // Original 240-crate snapshot remains untouched and readable via GET /api/v1/stock-snapshots/:snapshotId
        const originalReadRes = await app.inject({
          method: 'GET',
          url: `/api/v1/stock-snapshots/${acceptedSnapshot.snapshotId}`,
        });
        expect(originalReadRes.statusCode).toBe(200);
        expect(originalReadRes.json().reportedQuantity).toBe(240);
        expect(originalReadRes.json().sourceMessageId).toBe('msg_gvp_20261214_501');
        const finalCountRes = (await appPool.query('SELECT COUNT(*)::int AS count FROM stock_snapshots')) as { rows: Array<{ count: number }> };
        expect(Number(finalCountRes.rows[0].count)).toBe(initialCount + 2);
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
  it('fails safely on unconfigured storage (503) and unexpected DB failure (500) without leaking internals', async () => {
    const fixture = buildSyntheticSnapshotFixture();
    const unconfiguredApp = buildApp({ config: { port: 3000, host: '0.0.0.0' } });
    apps.push(unconfiguredApp);
    const res503 = await unconfiguredApp.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': fixture.idempotencyKey },
      payload: fixture.validPayload,
    });
    expect(res503.statusCode).toBe(503);
    expect(res503.json().error.code).toBe('DEPENDENCY_UNAVAILABLE');
    const logs: Array<Record<string, unknown>> = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
          if (line.trim()) logs.push(JSON.parse(line) as Record<string, unknown>);
        }
        callback();
      },
    });
    const failingPool: PostgresPoolLike = {
      async query() {
        throw Object.assign(new Error('DB connection dropped'), { code: '08006' });
      },
      async end() {},
    };
    const failingApp = buildApp({ dbPool: failingPool, logger: { stream } });
    apps.push(failingApp);
    const res500 = await failingApp.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': fixture.idempotencyKey,
        'x-request-id': 'req-contract-500',
      },
      payload: fixture.validPayload,
    });
    expect(res500.statusCode).toBe(500);
    expect(res500.json()).toEqual({ error: { code: 'INTERNAL_SERVER_ERROR', message: 'Internal Server Error' } });
    expect(logs.find((l) => l.requestId === 'req-contract-500')).toMatchObject({
      requestId: 'req-contract-500',
      statusCode: 500,
      errorCode: 'INTERNAL_SERVER_ERROR',
      operation: 'PostgresExchangePersistence.persistSnapshot',
      pgCode: '08006',
    });
  });
});
