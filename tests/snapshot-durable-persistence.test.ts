import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadEnvFileIfPresent } from '../src/env-file.js';
import { loadPostgresConnectionConfig } from '../src/config/database.js';
import { applyMigrations } from '../src/db/migrator.js';
import { createPostgresPool, PostgresPoolLike } from '../src/persistence/postgres-pool.js';
loadEnvFileIfPresent();
interface StoredSnapshotRow {
  snapshot_id: string; supplier_id: string; sku: string; source_message_id: string;
  source_version: string; warehouse_id: string; unit: string; reported_quantity: number;
  submitted_at: string; status: string; created_at: string;
}
interface StoredIdempotencyRow {
  idempotency_key: string; endpoint: string; request_fingerprint: string;
  response_status: number; response_body: string; resource_id: string;
}
class StatefulPostgresTestPool implements PostgresPoolLike {
  readonly snapshots = new Map<string, StoredSnapshotRow>();
  readonly idempotencyRecords = new Map<string, StoredIdempotencyRow>();
  private txSnapshots: Map<string, StoredSnapshotRow> | null = null;
  private txIdempotency: Map<string, StoredIdempotencyRow> | null = null;
  private lockChain: Promise<void> = Promise.resolve();
  private activeSnapshots() { return this.txSnapshots ?? this.snapshots; }
  private activeIdempotency() { return this.txIdempotency ?? this.idempotencyRecords; }
  async connect() {
    let releaseLock!: () => void;
    const prev = this.lockChain;
    this.lockChain = new Promise<void>((resolve) => { releaseLock = resolve; });
    await prev;
    return { query: (sql: string, params?: unknown[]) => this.query(sql, params), release: () => releaseLock() };
  }
  async query(sql: string, params: unknown[] = []): Promise<{ rows?: Record<string, unknown>[] }> {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    if (normalized === 'SELECT 1') return { rows: [{ '?column?': 1 }] };
    if (normalized === 'BEGIN') {
      this.txSnapshots = new Map(this.snapshots);
      this.txIdempotency = new Map(this.idempotencyRecords);
      return { rows: [] };
    }
    if (normalized === 'COMMIT') {
      if (this.txSnapshots && this.txIdempotency) {
        this.snapshots.clear();
        for (const [k, v] of this.txSnapshots) this.snapshots.set(k, v);
        this.idempotencyRecords.clear();
        for (const [k, v] of this.txIdempotency) this.idempotencyRecords.set(k, v);
      }
      this.txSnapshots = null; this.txIdempotency = null;
      return { rows: [] };
    }
    if (normalized === 'ROLLBACK') { this.txSnapshots = null; this.txIdempotency = null; return { rows: [] }; }
    if (normalized.startsWith('SELECT pg_advisory_xact_lock')) return { rows: [] };
    if (normalized.startsWith('SELECT endpoint, request_fingerprint, response_body FROM idempotency_records')) {
      const row = this.activeIdempotency().get(String(params[0]));
      return { rows: row ? [{ ...row }] : [] };
    }    if (normalized.startsWith('INSERT INTO stock_snapshots')) {
      const [snapshotId, supplierId, sku, sourceMessageId, sourceVersion, warehouseId, unit, reportedQuantity, submittedAt] =
        params as [string, string, string, string, string, string, string, number, string];
      if (supplierId === 'sup_riv_003' && sku === 'sku_tomato_roma_crate') {
        throw Object.assign(new Error('insert or update on table "stock_snapshots" violates foreign key constraint'), {
          code: '23503', constraint: 'fk_snapshots_membership',
        });
      }
      for (const existing of this.activeSnapshots().values()) {
        if (existing.supplier_id === supplierId && existing.source_message_id === sourceMessageId) {
          throw Object.assign(new Error('duplicate key'), { code: '23505', constraint: 'uq_snapshots_source_msg' });
        }
      }
      const row: StoredSnapshotRow = {
        snapshot_id: snapshotId, supplier_id: supplierId, sku, source_message_id: sourceMessageId,
        source_version: sourceVersion, warehouse_id: warehouseId, unit, reported_quantity: reportedQuantity,
        submitted_at: submittedAt, status: 'PENDING_RECEIPT', created_at: '2026-12-09T11:00:05.000Z',
      };
      this.activeSnapshots().set(snapshotId, row);
      return { rows: [{ ...row }] };
    }
    if (normalized.startsWith('INSERT INTO idempotency_records')) {
      const [key, endpoint, fingerprint, responseBody, resourceId] = params as [string, string, string, string, string];
      if (this.activeIdempotency().has(key)) {
        throw Object.assign(new Error('duplicate key'), { code: '23505', constraint: 'idempotency_records_pkey' });
      }
      this.activeIdempotency().set(key, {
        idempotency_key: key, endpoint, request_fingerprint: fingerprint,
        response_status: 201, response_body: responseBody, resource_id: resourceId,
      });
      return { rows: [] };
    }
    if (normalized.startsWith('SELECT snapshot_id, source_message_id, supplier_id, reported_quantity FROM stock_snapshots')) {
      const row = this.activeSnapshots().get(String(params[0]));
      return { rows: row ? [{ ...row }] : [] };
    }
    if (normalized === 'SELECT COUNT(*)::int AS count FROM stock_snapshots') {
      return { rows: [{ count: this.activeSnapshots().size }] };
    }
    throw new Error(`Unsupported SQL: ${normalized}`);
  }
  async end(): Promise<void> {}
}const validPayload = {
  sourceMessageId: 'msg_gvp_20261209_901',
  sourceVersion: 'v1',
  supplierId: 'sup_gvp_001',
  warehouseId: 'wh_ndc_014',
  sku: 'sku_tomato_roma_crate',
  unit: 'crates',
  reportedQuantity: 240,
  submittedAt: '2026-12-09T11:00:00Z',
};
const apps: FastifyInstance[] = [];
afterEach(async () => { while (apps.length > 0) await apps.pop()!.close(); });
describe('Durable stock snapshot persistence and cross-process idempotency', () => {
  it('stores accepted snapshot with sourceMessageId, enforces cross-restart idempotency, and rejects inconsistent supplier-product identity', async () => {
    const dbPool = new StatefulPostgresTestPool();
    const app1 = buildApp({ dbPool });
    const createRes = await app1.inject({
      method: 'POST', url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_durable_001' },
      payload: validPayload,
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.persisted).toBe(true);
    expect(created.persistenceMode).toBe('POSTGRES');
    expect(created.sourceMessageId).toBe(validPayload.sourceMessageId);
    const storedRes = await dbPool.query(
      'SELECT snapshot_id, source_message_id, supplier_id, reported_quantity FROM stock_snapshots WHERE snapshot_id = $1',
      [created.snapshotId],
    );
    expect(storedRes.rows![0]).toMatchObject({ snapshot_id: created.snapshotId, source_message_id: validPayload.sourceMessageId });
    await app1.close();
    const app2 = buildApp({ dbPool });
    apps.push(app2);
    const replayRes = await app2.inject({
      method: 'POST', url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_durable_001' },
      payload: validPayload,
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.json().snapshotId).toBe(created.snapshotId);
    const conflictRes = await app2.inject({
      method: 'POST', url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_durable_001' },
      payload: { ...validPayload, reportedQuantity: 999 },
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    const badMembershipRes = await app2.inject({
      method: 'POST', url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_bad_pair_001' },
      payload: { ...validPayload, sourceMessageId: 'msg_bad_pair_001', supplierId: 'sup_riv_003' },
    });
    expect(badMembershipRes.statusCode).toBe(422);
    expect(badMembershipRes.json().error.code).toBe('UNPROCESSABLE_ENTITY');
    const countRes = await dbPool.query('SELECT COUNT(*)::int AS count FROM stock_snapshots');
    expect(countRes.rows![0].count).toBe(1);
  });  const dbUrl = process.env.DATABASE_URL?.trim() ?? '';
  const hasLivePg = Boolean(dbUrl) && !dbUrl.includes('://user:');
  it.skipIf(!hasLivePg)(
    'verifies the complete snapshot contract, sourceMessageId storage, cross-restart idempotency, and FK rejection against migrated PostgreSQL',
    async () => {
      const pgConfig = loadPostgresConnectionConfig(process.env);
      const pool = createPostgresPool(pgConfig);
      try {
        await applyMigrations(pool, resolve('db/migrations'));
        const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const key = `idem_pg_${suffix}`;
        const msgId = `msg_pg_${suffix}`;
        const payload = { ...validPayload, sourceMessageId: msgId };
        const beforeCountRes = await pool.query('SELECT COUNT(*)::int AS count FROM stock_snapshots');
        const initialCount = Number(beforeCountRes.rows[0].count);
        const sharedAppPool = { query: pool.query.bind(pool), connect: pool.connect.bind(pool), end: async () => {} };
        const app1 = buildApp({ dbPool: sharedAppPool });
        const createRes = await app1.inject({
          method: 'POST', url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': key },
          payload,
        });
        expect(createRes.statusCode).toBe(201);
        const created = createRes.json();
        expect(created.persisted).toBe(true);
        expect(created.persistenceMode).toBe('POSTGRES');
        expect(created.sourceMessageId).toBe(msgId);
        await app1.close();
        const dbRowRes = await pool.query(
          'SELECT snapshot_id, source_message_id, supplier_id, sku, reported_quantity FROM stock_snapshots WHERE snapshot_id = $1',
          [created.snapshotId],
        );
        expect(dbRowRes.rows).toHaveLength(1);
        expect(dbRowRes.rows[0]).toEqual({
          snapshot_id: created.snapshotId,
          source_message_id: msgId,
          supplier_id: validPayload.supplierId,
          sku: validPayload.sku,
          reported_quantity: validPayload.reportedQuantity,
        });
        const app2 = buildApp({ dbPool: sharedAppPool });
        apps.push(app2);
        const replayRes = await app2.inject({
          method: 'POST', url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': key },
          payload,
        });
        expect(replayRes.statusCode).toBe(200);
        expect(replayRes.json().snapshotId).toBe(created.snapshotId);
        const conflictRes = await app2.inject({
          method: 'POST', url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': key },
          payload: { ...payload, reportedQuantity: 500 },
        });
        expect(conflictRes.statusCode).toBe(409);
        expect(conflictRes.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
        const inconsistentPairRes = await app2.inject({
          method: 'POST', url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': `${key}_bad_pair` },
          payload: { ...payload, sourceMessageId: `${msgId}_bad_pair`, supplierId: 'sup_riv_003' },
        });
        expect(inconsistentPairRes.statusCode).toBe(422);
        expect(inconsistentPairRes.json().error.code).toBe('UNPROCESSABLE_ENTITY');
        const missingIdRes = await app2.inject({
          method: 'POST', url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json' },
          payload,
        });
        expect(missingIdRes.statusCode).toBe(400);
        expect(missingIdRes.json().error.code).toBe('VALIDATION_ERROR');
        const afterCountRes = await pool.query('SELECT COUNT(*)::int AS count FROM stock_snapshots');
        expect(Number(afterCountRes.rows[0].count)).toBe(initialCount + 1);
      } finally {
        await pool.end();
      }
    },
  );
});