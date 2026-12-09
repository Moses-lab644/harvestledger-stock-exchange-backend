import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
interface ReceiptInput {
  idempotencyKey: string;
  sourceMessageId: string;
  warehouseId: string;
  snapshotId: string;
  sku: string;
  unit: string;
  receivedQuantity: number;
  receivedAt: string;
}
interface StoredReceipt {
  receiptId: string;
  sourceMessageId: string;
  warehouseId: string;
  snapshotId: string;
  receivedQuantity: number;
  varianceQuantity: number;
}
function fingerprint(input: ReceiptInput): string {
  const canonical = JSON.stringify({
    sourceMessageId: input.sourceMessageId,
    warehouseId: input.warehouseId,
    snapshotId: input.snapshotId,
    sku: input.sku,
    unit: input.unit,
    receivedQuantity: input.receivedQuantity,
    receivedAt: input.receivedAt,
  });
  return createHash('sha256').update(canonical).digest('hex');
}
class NaiveApplicationOnlyReceiptStore {
  public receipts: StoredReceipt[] = [];
  async submit(input: ReceiptInput, reportedQuantity: number) {
    const existing = this.receipts.find(
      (r) =>
        r.warehouseId === input.warehouseId &&
        r.sourceMessageId === input.sourceMessageId
    );
    if (existing) {
      return { status: 200, body: existing };
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    const created: StoredReceipt = {
      receiptId: `rcpt_naive_${this.receipts.length + 1}`,
      sourceMessageId: input.sourceMessageId,
      warehouseId: input.warehouseId,
      snapshotId: input.snapshotId,
      receivedQuantity: input.receivedQuantity,
      varianceQuantity: input.receivedQuantity - reportedQuantity,
    };
    this.receipts.push(created);
    return { status: 201, body: created };
  }
}
class ConstraintProtectedReceiptStore {
  public receipts: StoredReceipt[] = [];
  private byIdempotencyKey = new Map<
    string,
    { hash: string; status: number; body: StoredReceipt }
  >();
  private byExternalRef = new Map<
    string,
    { hash: string; body: StoredReceipt }
  >();
  private inFlightLocks = new Map<string, Promise<unknown>>();
  async submit(
    input: ReceiptInput,
    reportedQuantity: number
  ): Promise<{ status: number; body?: StoredReceipt; error?: string }> {
    const externalRefKey = `${input.warehouseId}::${input.sourceMessageId}`;
    const lockKey = `${input.idempotencyKey}|${externalRefKey}`;
    while (this.inFlightLocks.has(externalRefKey) || this.inFlightLocks.has(lockKey)) {
      const pending =
        this.inFlightLocks.get(externalRefKey) ?? this.inFlightLocks.get(lockKey);
      await pending;
    }
    let releaseLock!: () => void;
    const lockPromise = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    this.inFlightLocks.set(externalRefKey, lockPromise);
    this.inFlightLocks.set(lockKey, lockPromise);
    try {
      const hash = fingerprint(input);
      const idemRecord = this.byIdempotencyKey.get(input.idempotencyKey);
      if (idemRecord) {
        if (idemRecord.hash !== hash) {
          return { status: 409, error: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH' };
        }
        return { status: 200, body: idemRecord.body };
      }
      const existingByRef = this.byExternalRef.get(externalRefKey);
      if (existingByRef) {
        if (existingByRef.hash !== hash) {
          return { status: 409, error: 'DUPLICATE_SOURCE_MESSAGE_CONFLICT' };
        }
        this.byIdempotencyKey.set(input.idempotencyKey, {
          hash,
          status: 200,
          body: existingByRef.body,
        });
        return { status: 200, body: existingByRef.body };
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
      const created: StoredReceipt = {
        receiptId: 'rcpt_20261209_0118',
        sourceMessageId: input.sourceMessageId,
        warehouseId: input.warehouseId,
        snapshotId: input.snapshotId,
        receivedQuantity: input.receivedQuantity,
        varianceQuantity: input.receivedQuantity - reportedQuantity,
      };
      this.receipts.push(created);
      this.byExternalRef.set(externalRefKey, { hash, body: created });
      this.byIdempotencyKey.set(input.idempotencyKey, {
        hash,
        status: 201,
        body: created,
      });
      return { status: 201, body: created };
    } finally {
      this.inFlightLocks.delete(externalRefKey);
      this.inFlightLocks.delete(lockKey);
      releaseLock();
    }
  }
}
describe('Duplicate-Receipt Protection Concurrency Verification', () => {
  const basePayload: ReceiptInput = {
    idempotencyKey: 'idem_ndc_20261209_088',
    sourceMessageId: 'msg_ndc_20261209_088',
    warehouseId: 'wh_ndc_014',
    snapshotId: 'snap_20261209_0042',
    sku: 'sku_tomato_roma_crate',
    unit: 'crates',
    receivedQuantity: 210,
    receivedAt: '2026-12-09T11:15:00Z',
  };
  it('demonstrates that an application-only SELECT-then-INSERT check races under 10 concurrent retries', async () => {
    const naiveStore = new NaiveApplicationOnlyReceiptStore();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => naiveStore.submit(basePayload, 240))
    );
    expect(naiveStore.receipts.length).toBeGreaterThan(1);
    expect(results.filter((r) => r.status === 201).length).toBe(10);
  });
  it('persists exactly 1 receipt and returns deterministic 201/200/409 responses under concurrent load', async () => {
    const protectedStore = new ConstraintProtectedReceiptStore();
    const concurrentRequests = Array.from({ length: 10 }, (_, idx) => ({
      ...basePayload,
      idempotencyKey:
        idx < 5 ? 'idem_ndc_20261209_088' : `idem_ndc_batch_retry_${idx}`,
    }));
    const responses = await Promise.all(
      concurrentRequests.map((req) => protectedStore.submit(req, 240))
    );
    expect(protectedStore.receipts).toHaveLength(1);
    expect(protectedStore.receipts[0]).toEqual({
      receiptId: 'rcpt_20261209_0118',
      sourceMessageId: 'msg_ndc_20261209_088',
      warehouseId: 'wh_ndc_014',
      snapshotId: 'snap_20261209_0042',
      receivedQuantity: 210,
      varianceQuantity: -30,
    });
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 200)).toHaveLength(9);
    const conflictResponse = await protectedStore.submit(
      {
        ...basePayload,
        idempotencyKey: 'idem_ndc_conflict_attempt',
        receivedQuantity: 195,
      },
      240
    );
    expect(conflictResponse.status).toBe(409);
    expect(conflictResponse.error).toBe('DUPLICATE_SOURCE_MESSAGE_CONFLICT');
    expect(protectedStore.receipts).toHaveLength(1);
  });
});
