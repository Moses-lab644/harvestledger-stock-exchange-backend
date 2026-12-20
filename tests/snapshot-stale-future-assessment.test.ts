import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import {
  DEFAULT_SNAPSHOT_FUTURE_SKEW_MINUTES,
  DEFAULT_SNAPSHOT_MAX_AGE_MINUTES,
  loadAppConfig,
  parseSnapshotFutureSkewMinutes,
  parseSnapshotMaxAgeMinutes,
} from '../src/config/app-config.js';
import { ConfigError } from '../src/config/database.js';
import {
  CreateStockSnapshotRecordInput,
  ExchangePersistenceBoundary,
  StoredStockSnapshotRecord,
} from '../src/persistence/exchange-repository.js';
function createMemoryPersistence() {
  const rows = new Map<string, StoredStockSnapshotRecord>();
  const saveSnapshot = vi.fn(async (input: CreateStockSnapshotRecordInput): Promise<StoredStockSnapshotRecord> => {
    const record: StoredStockSnapshotRecord = {
      snapshotId: `snap_mem_${rows.size + 1}`,
      sourceMessageId: input.sourceMessageId,
      sourceVersion: input.sourceVersion,
      supplierId: input.supplierId,
      warehouseId: input.warehouseId,
      sku: input.sku,
      unit: input.unit,
      reportedQuantity: input.reportedQuantity,
      submittedAt: input.submittedAt,
      status: input.status ?? 'ACCEPTED_FOR_USE',
      qualityReasonCode: input.qualityReasonCode,
      qualityAssessedAt: input.qualityAssessedAt,
      persisted: true,
      persistenceMode: 'POSTGRES',
      createdAt: input.qualityAssessedAt ?? '2026-12-15T12:00:00.000Z',
    };
    rows.set(record.snapshotId, record);
    return record;
  });
  const persistence: ExchangePersistenceBoundary = {
    snapshots: {
      saveSnapshot,
      findSnapshotById: async (id) => rows.get(id) ?? null,
    },
    receipts: { saveReceiptWithReconciliation: vi.fn() },
  };
  return { persistence, saveSnapshot, rows };
}
describe('Stale and future snapshot data assessment with fixed assessment clock', () => {
  const FIXED_NOW_ISO = '2026-12-15T12:00:00.000Z';
  const fixedNow = () => new Date(FIXED_NOW_ISO);
  const basePayload = {
    sourceMessageId: 'msg_boundary_001',
    sourceVersion: 'v1',
    supplierId: 'sup_gvp_001',
    warehouseId: 'wh_ndc_014',
    sku: 'sku_tomato_roma_crate',
    unit: 'crates',
    reportedQuantity: 120,
    submittedAt: '2026-12-15T11:30:00.000Z',
  };
  it('parses configurable SNAPSHOT_MAX_AGE_MINUTES and SNAPSHOT_FUTURE_SKEW_MINUTES thresholds', () => {
    expect(parseSnapshotMaxAgeMinutes(undefined)).toBe(DEFAULT_SNAPSHOT_MAX_AGE_MINUTES);
    expect(parseSnapshotMaxAgeMinutes('45')).toBe(45);
    expect(parseSnapshotFutureSkewMinutes(undefined)).toBe(DEFAULT_SNAPSHOT_FUTURE_SKEW_MINUTES);
    expect(parseSnapshotFutureSkewMinutes('0')).toBe(0);
    expect(parseSnapshotFutureSkewMinutes('10')).toBe(10);
    const cfg = loadAppConfig({
      SNAPSHOT_MAX_AGE_MINUTES: '60',
      SNAPSHOT_FUTURE_SKEW_MINUTES: '2',
    });
    expect(cfg.snapshotPolicy).toEqual({
      maxAgeMinutes: 60,
      maxFutureSkewMinutes: 2,
    });
    expect(() => parseSnapshotMaxAgeMinutes('0')).toThrow(ConfigError);
    expect(() => parseSnapshotMaxAgeMinutes('-5')).toThrow(ConfigError);
    expect(() => parseSnapshotMaxAgeMinutes('abc')).toThrow(ConfigError);
    expect(() => parseSnapshotFutureSkewMinutes('-1')).toThrow(ConfigError);
    expect(() => parseSnapshotFutureSkewMinutes('1.5')).toThrow(ConfigError);
  });
  it('treats snapshots inside or exactly on maxAgeMinutes as current (ACCEPTED_FOR_USE) and snapshots strictly past it as stale (ACCEPTED_REVIEW_REQUIRED)', async () => {
    const { persistence } = createMemoryPersistence();
    const app = buildApp({
      persistence,
      snapshotPolicy: { maxAgeMinutes: 60, maxFutureSkewMinutes: 5 },
      now: fixedNow,
    });
    const freshRes = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_fresh_59m' },
      payload: { ...basePayload, sourceMessageId: 'msg_fresh_59m', submittedAt: '2026-12-15T11:01:00.000Z' },
    });
    expect(freshRes.statusCode).toBe(201);
    expect(freshRes.json()).toMatchObject({
      status: 'ACCEPTED_FOR_USE',
      qualityReasonCode: 'WITHIN_STALE_THRESHOLD',
      qualityAssessedAt: FIXED_NOW_ISO,
    });
    const exactBoundaryRes = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_exact_60m' },
      payload: { ...basePayload, sourceMessageId: 'msg_exact_60m', submittedAt: '2026-12-15T11:00:00.000Z' },
    });
    expect(exactBoundaryRes.statusCode).toBe(201);
    expect(exactBoundaryRes.json()).toMatchObject({
      status: 'ACCEPTED_FOR_USE',
      qualityReasonCode: 'WITHIN_STALE_THRESHOLD',
      qualityAssessedAt: FIXED_NOW_ISO,
    });
    const staleByMsRes = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_stale_60m_1ms' },
      payload: { ...basePayload, sourceMessageId: 'msg_stale_60m_1ms', submittedAt: '2026-12-15T10:59:59.999Z' },
    });
    expect(staleByMsRes.statusCode).toBe(201);
    expect(staleByMsRes.json()).toMatchObject({
      status: 'ACCEPTED_REVIEW_REQUIRED',
      qualityReasonCode: 'STALE_SNAPSHOT_SUBMISSION',
      qualityAssessedAt: FIXED_NOW_ISO,
    });
    const staleByMinRes = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_stale_61m' },
      payload: { ...basePayload, sourceMessageId: 'msg_stale_61m', submittedAt: '2026-12-15T10:59:00.000Z' },
    });
    expect(staleByMinRes.statusCode).toBe(201);
    expect(staleByMinRes.json()).toMatchObject({
      status: 'ACCEPTED_REVIEW_REQUIRED',
      qualityReasonCode: 'STALE_SNAPSHOT_SUBMISSION',
      qualityAssessedAt: FIXED_NOW_ISO,
    });
  });
  it('allows minor future clock skew up to maxFutureSkewMinutes while rejecting future snapshot timestamps beyond it with 422', async () => {
    const { persistence, saveSnapshot } = createMemoryPersistence();
    const app = buildApp({
      persistence,
      snapshotPolicy: { maxAgeMinutes: 1440, maxFutureSkewMinutes: 5 },
      now: fixedNow,
    });
    const allowedSkewRes = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_skew_5m' },
      payload: { ...basePayload, sourceMessageId: 'msg_skew_5m', submittedAt: '2026-12-15T12:05:00.000Z' },
    });
    expect(allowedSkewRes.statusCode).toBe(201);
    expect(allowedSkewRes.json()).toMatchObject({
      status: 'ACCEPTED_FOR_USE',
      qualityReasonCode: 'WITHIN_STALE_THRESHOLD',
      submittedAt: '2026-12-15T12:05:00.000Z',
      qualityAssessedAt: FIXED_NOW_ISO,
    });
    expect(saveSnapshot).toHaveBeenCalledTimes(1);
    const futureByMsRes = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_future_5m_1ms' },
      payload: { ...basePayload, sourceMessageId: 'msg_future_5m_1ms', submittedAt: '2026-12-15T12:05:00.001Z' },
    });
    expect(futureByMsRes.statusCode).toBe(422);
    expect(futureByMsRes.json().error.code).toBe('UNPROCESSABLE_ENTITY');
    expect(saveSnapshot).toHaveBeenCalledTimes(1);
    const farFutureRes = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_future_2099' },
      payload: { ...basePayload, sourceMessageId: 'msg_future_2099', submittedAt: '2099-01-01T00:00:00.000Z' },
    });
    expect(farFutureRes.statusCode).toBe(422);
    expect(farFutureRes.json().error.code).toBe('UNPROCESSABLE_ENTITY');
    expect(saveSnapshot).toHaveBeenCalledTimes(1);
  });
  it('enforces zero future clock skew when maxFutureSkewMinutes is configured to 0', async () => {
    const { persistence, saveSnapshot } = createMemoryPersistence();
    const app = buildApp({
      persistence,
      snapshotPolicy: { maxAgeMinutes: 60, maxFutureSkewMinutes: 0 },
      now: fixedNow,
    });
    const exactNowRes = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_zero_skew_exact' },
      payload: { ...basePayload, sourceMessageId: 'msg_zero_skew_exact', submittedAt: FIXED_NOW_ISO },
    });
    expect(exactNowRes.statusCode).toBe(201);
    expect(exactNowRes.json().status).toBe('ACCEPTED_FOR_USE');
    expect(saveSnapshot).toHaveBeenCalledTimes(1);
    const futureRes = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_zero_skew_future' },
      payload: { ...basePayload, sourceMessageId: 'msg_zero_skew_future', submittedAt: '2026-12-15T12:00:00.001Z' },
    });
    expect(futureRes.statusCode).toBe(422);
    expect(saveSnapshot).toHaveBeenCalledTimes(1);
  });
});
