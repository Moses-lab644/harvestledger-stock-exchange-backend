import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { PostgresPoolLike } from '../src/persistence/postgres-pool.js';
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
  it('maps unknown supplier or product foreign-key failures (23503) to a safe 422 client-correctable error without leaking SQL', async () => {
    const logs: Array<Record<string, unknown>> = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
          if (line.trim()) logs.push(JSON.parse(line) as Record<string, unknown>);
        }
        callback();
      },
    });
    const fkFailurePool: PostgresPoolLike = {
      async query(sql: string) {
        if (sql.includes('INSERT INTO stock_snapshots')) {
          const err = Object.assign(
            new Error('insert or update on table "stock_snapshots" violates foreign key constraint "fk_snapshots_membership"'),
            { code: '23503', constraint: 'fk_snapshots_membership' },
          );
          throw err;
        }
        return { rows: [] };
      },
      async end() {},
    };
    const app = buildApp({ dbPool: fkFailurePool, logger: { stream } });
    apps.push(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'idem_unknown_ref_401',
        'x-request-id': 'req-unknown-ref-401',
      },
      payload: { ...validSnapshot, supplierId: 'sup_unknown_999' },
    });
    expect(res.statusCode).toBe(422);
    expect(res.headers['x-request-id']).toBe('req-unknown-ref-401');
    expect(res.json()).toEqual({
      error: {
        code: 'UNPROCESSABLE_ENTITY',
        message: 'Unknown supplierId, warehouseId, sku, or unauthorized supplier-product pairing',
      },
    });
    expect(res.body).not.toContain('fk_snapshots_membership');
    expect(res.body).not.toContain('idem_unknown_ref_401');
    const warnLog = logs.find((l) => l.requestId === 'req-unknown-ref-401' && l.errorCode === 'UNPROCESSABLE_ENTITY');
    expect(warnLog).toMatchObject({
      requestId: 'req-unknown-ref-401',
      statusCode: 422,
      errorCode: 'UNPROCESSABLE_ENTITY',
      requestContext: {
        supplierId: 'sup_unknown_999',
        warehouseId: 'wh_ndc_014',
        sku: 'sku_tomato_roma_crate',
        sourceMessageId: 'msg_gvp_20261214_401',
      },
    });
  });
  it('returns a generic 500 response on unexpected database failures while recording correlated non-sensitive diagnostics', async () => {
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
    expect(res.body).not.toContain('administrator command');
    expect(res.body).not.toContain('idem_db_crash_secret_401');
    const errorLog = logs.find((l) => l.requestId === 'req-db-crash-401' && l.errorCode === 'INTERNAL_SERVER_ERROR');
    expect(errorLog).toMatchObject({
      requestId: 'req-db-crash-401',
      method: 'POST',
      route: '/api/v1/stock-snapshots',
      statusCode: 500,
      errorCode: 'INTERNAL_SERVER_ERROR',
      pgCode: '57P01',
      diagnosticDetail: 'Unexpected database failure (SQLSTATE 57P01)',
      requestContext: {
        supplierId: 'sup_gvp_001',
        warehouseId: 'wh_ndc_014',
        sku: 'sku_tomato_roma_crate',
        sourceMessageId: 'msg_gvp_20261214_401',
      },
    });
    expect(JSON.stringify(logs)).not.toContain('topsecret');
    expect(JSON.stringify(logs)).not.toContain('idem_db_crash_secret_401');
  });
});