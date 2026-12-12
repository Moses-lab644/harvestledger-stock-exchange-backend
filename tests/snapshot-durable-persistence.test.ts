import { afterEach, describe, expect, it } from 'vitest';
import { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { PostgresPoolLike } from '../src/persistence/postgres-pool.js';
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
  it('stores the accepted snapshot and exact sourceMessageId in database storage and returns it', async () => {
    const dbPool = new StatefulPostgresTestPool();
    const app = buildApp({ dbPool });
    apps.push(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_durable_001' },
      payload: validPayload,
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.persisted).toBe(true);
    expect(body.persistenceMode).toBe('POSTGRES');
    expect(body.sourceMessageId).toBe(validPayload.sourceMessageId);
    const storedRes = await dbPool.query(
      'SELECT snapshot_id, source_message_id, supplier_id, reported_quantity FROM stock_snapshots WHERE snapshot_id = $1',
      [body.snapshotId],
    );
    expect(storedRes.rows).toHaveLength(1);
    expect(storedRes.rows![0]).toMatchObject({
      snapshot_id: body.snapshotId,
      source_message_id: validPayload.sourceMessageId,
      supplier_id: validPayload.supplierId,
      reported_quantity: validPayload.reportedQuantity,
    });
  });
  it('preserves idempotency replay and rejects conflicting payload after application restart without creating a second row', async () => {
    const dbPool = new StatefulPostgresTestPool();
    const appInstance1 = buildApp({ dbPool });
    const first = await appInstance1.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_restart_001' },
      payload: validPayload,
    });
    expect(first.statusCode).toBe(201);
    await appInstance1.close();
    const appInstance2 = buildApp({ dbPool });
    apps.push(appInstance2);
    const replay = await appInstance2.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_restart_001' },
      payload: validPayload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().snapshotId).toBe(first.json().snapshotId);
    expect(replay.json().sourceMessageId).toBe(validPayload.sourceMessageId);
    const conflict = await appInstance2.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_restart_001' },
      payload: { ...validPayload, reportedQuantity: 999 },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(conflict.body).not.toContain('idem_restart_001');
    const invalid = await appInstance2.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_invalid_001' },
      payload: { ...validPayload, reportedQuantity: -5 },
    });
    expect(invalid.statusCode).toBe(400);
    const countRes = await dbPool.query('SELECT COUNT(*)::int AS count FROM stock_snapshots');
    expect(countRes.rows![0].count).toBe(1);
  });
});