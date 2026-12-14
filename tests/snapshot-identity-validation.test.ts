import { afterEach, describe, expect, it, vi } from 'vitest';
import { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type {
  CreateStockSnapshotRecordInput,
  ExchangePersistenceBoundary,
  StoredStockSnapshotRecord,
} from '../src/persistence/exchange-repository.js';
const validBody = {
  sourceMessageId: 'msg_gvp_20261209_001',
  sourceVersion: 'v1',
  supplierId: 'sup_gvp_001',
  warehouseId: 'wh_ndc_014',
  sku: 'sku_tomato_roma_crate',
  unit: 'crates',
  reportedQuantity: 240,
  submittedAt: '2026-12-09T11:00:00Z',
};
const apps: FastifyInstance[] = [];
afterEach(async () => {
  while (apps.length > 0) {
    await apps.pop()!.close();
  }
});
function createHarness() {
  const saveSnapshot = vi.fn(
    async (input: CreateStockSnapshotRecordInput): Promise<StoredStockSnapshotRecord> => ({
      snapshotId: `snap_test_${input.sourceMessageId}`,
      sourceMessageId: input.sourceMessageId,
      sourceVersion: input.sourceVersion,
      supplierId: input.supplierId,
      warehouseId: input.warehouseId,
      sku: input.sku,
      unit: input.unit,
      reportedQuantity: input.reportedQuantity,
      submittedAt: input.submittedAt,
      status: 'ACCEPTED_FOR_USE',
      persisted: false,
      persistenceMode: 'CONTRACT_PLACEHOLDER',
      createdAt: '2026-12-09T11:00:05Z',
    }),
  );
  const persistence = {
    snapshots: { saveSnapshot },
    receipts: { saveReceiptWithReconciliation: vi.fn() },
  } as unknown as ExchangePersistenceBoundary;
  const app = buildApp({ persistence });
  apps.push(app);
  const post = (body: unknown, headers: Record<string, string> = { 'idempotency-key': 'idem_gvp_001' }) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', ...headers },
      payload: body as object,
    });
  return { saveSnapshot, post };
}
describe('Snapshot identity validation at the /api/v1 boundary', () => {
  it('accepts a valid submission and passes the source message reference to persistence', async () => {
    const { saveSnapshot, post } = createHarness();
    const res = await post(validBody);
    expect(res.statusCode).toBe(201);
    expect(res.json().sourceMessageId).toBe(validBody.sourceMessageId);
    expect(saveSnapshot).toHaveBeenCalledTimes(1);
    expect(saveSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ sourceMessageId: validBody.sourceMessageId, idempotencyKey: 'idem_gvp_001' }),
    );
  });
  it.each(Object.keys(validBody))('rejects a missing %s with 400 and writes nothing', async (field) => {
    const { saveSnapshot, post } = createHarness();
    const body: Record<string, unknown> = { ...validBody };
    delete body[field];
    const res = await post(body);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
    expect(saveSnapshot).not.toHaveBeenCalled();
  });
  it.each([
    ['sourceMessageId', ''],
    ['sourceMessageId', '   '],
    ['sourceMessageId', 'x'.repeat(129)],
    ['supplierId', '   '],
    ['warehouseId', '   '],
    ['sku', '   '],
    ['unit', '   '],
    ['sourceVersion', ''],
    ['reportedQuantity', -1],
    ['reportedQuantity', 1.5],
    ['reportedQuantity', '240'],
    ['reportedQuantity', null],
    ['submittedAt', 'yesterday'],
    ['submittedAt', '2026-12-09'],
    ['submittedAt', 1796800000],
  ])('rejects malformed %s (%j) with 400 and writes nothing', async (field, value) => {
    const { saveSnapshot, post } = createHarness();
    const res = await post({ ...validBody, [field]: value });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
    expect(saveSnapshot).not.toHaveBeenCalled();
  });
  it.each([
    ['empty', ''],
    ['whitespace only', '   '],
    ['too long', 'k'.repeat(129)],
  ])('rejects an Idempotency-Key that is %s', async (_label, key) => {
    const { saveSnapshot, post } = createHarness();
    const res = await post(validBody, { 'idempotency-key': key });
    expect(res.statusCode).toBe(400);
    expect(saveSnapshot).not.toHaveBeenCalled();
  });
  it('rejects a missing Idempotency-Key header', async () => {
    const { saveSnapshot, post } = createHarness();
    const res = await post(validBody, {});
    expect(res.statusCode).toBe(400);
    expect(saveSnapshot).not.toHaveBeenCalled();
  });
  it('rejects a reused key with a different payload (409) without writing again or echoing the key', async () => {
    const { saveSnapshot, post } = createHarness();
    expect((await post(validBody)).statusCode).toBe(201);
    const res = await post({ ...validBody, reportedQuantity: 241 });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(res.body).not.toContain('idem_gvp_001');
    expect(saveSnapshot).toHaveBeenCalledTimes(1);
  });
  it('replays the original result (200) for the same key and payload, whatever the property order', async () => {
    const { saveSnapshot, post } = createHarness();
    const first = await post(validBody);
    const reordered = Object.fromEntries(Object.entries(validBody).reverse());
    const second = await post(reordered);
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.json().snapshotId).toBe(first.json().snapshotId);
    expect(saveSnapshot).toHaveBeenCalledTimes(1);
  });
  it('writes once when two identical requests arrive together', async () => {
    const { saveSnapshot, post } = createHarness();
    const results = await Promise.all([post(validBody), post(validBody)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    expect(saveSnapshot).toHaveBeenCalledTimes(1);
  });
  it('does not remember a key whose write failed, so a retry can succeed', async () => {
    const { saveSnapshot, post } = createHarness();
    saveSnapshot.mockRejectedValueOnce(new Error('simulated write failure'));
    expect((await post(validBody)).statusCode).toBe(500);
    expect((await post(validBody)).statusCode).toBe(201);
    expect(saveSnapshot).toHaveBeenCalledTimes(2);
  });
  it('preserves /api/v1 backward compatibility for previously valid non-blank identifiers (spaces/slashes/dashes), large quantities, and legacy Idempotency-Key values', async () => {
    const { saveSnapshot, post } = createHarness();
    const res = await post(
      { ...validBody, sourceMessageId: ' msg gvp 001 ', warehouseId: 'wh/ndc-01', reportedQuantity: 2147483648 },
      { 'idempotency-key': '-legacy/key with-chars:01' },
    );
    expect(res.statusCode).toBe(201);
    expect(saveSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        reportedQuantity: 2147483648,
        idempotencyKey: '-legacy/key with-chars:01',
      }),
    );
  });
});