import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
interface ReceiptInput {
  idempotencyKey: string;
  supplierId: string;
  externalReceiptRef: string;
  warehouseId: string;
  snapshotId: string;
  sku: string;
  unit: string;
  receivedQuantity: number;
  receivedAt: string;
}
interface StoredReceipt {
  receiptId: string;
  supplierId: string;
  externalReceiptRef: string;
  warehouseId: string;
  snapshotId: string;
  receivedQuantity: number;
  varianceQuantity: number;
  inventoryEligible: boolean;
}
function fingerprint(input: ReceiptInput): string {
  const canonical = JSON.stringify({
    supplierId: input.supplierId,
    externalReceiptRef: input.externalReceiptRef,
    warehouseId: input.warehouseId,
    snapshotId: input.snapshotId,
    sku: input.sku,
    unit: input.unit,
    receivedQuantity: input.receivedQuantity,
    receivedAt: input.receivedAt,
  });
  return createHash('sha256').update(canonical).digest('hex');
}
/**
 * Simulates an application-only pre-insert SELECT check on (supplier_id, external_receipt_ref)
 * across concurrent application workers, demonstrating the TOCTOU race condition.
 */
class NaiveApplicationOnlyReceiptStore {
  public receipts: StoredReceipt[] = [];
  async submit(input: ReceiptInput, reportedQuantity: number) {
    const existing = this.receipts.find(
      (r) =>
        r.supplierId === input.supplierId &&
        r.externalReceiptRef === input.externalReceiptRef
    );
    if (existing) {
      return { status: 200, body: existing };
    }
    // Simulated async DB round-trip gap between pre-insert lookup and INSERT
    await new Promise((resolve) => setTimeout(resolve, 10));
    const created: StoredReceipt = {
      receiptId: `rcpt_naive_${this.receipts.length + 1}`,
      supplierId: input.supplierId,
      externalReceiptRef: input.externalReceiptRef,
      warehouseId: input.warehouseId,
      snapshotId: input.snapshotId,
      receivedQuantity: input.receivedQuantity,
      varianceQuantity: input.receivedQuantity - reportedQuantity,
      inventoryEligible: true,
    };
    this.receipts.push(created);
    return { status: 201, body: created };
  }
}
/**
 * Models PostgreSQL UNIQUE (supplier_id, external_receipt_ref) index lock coordination
 * across competing application instances, returning 201 on initial insert, 200 on matching
 * retry, and 409 on conflicting business data without creating a second receipt.
 */
class ConstraintProtectedReceiptStore {
  public receipts: StoredReceipt[] = [];
  private bySupplierExternalRef = new Map<
    string,
    { hash: string; body: StoredReceipt }
  >();
  private inFlightIndexLocks = new Map<string, Promise<void>>();
  async submit(
    input: ReceiptInput,
    reportedQuantity: number
  ): Promise<{ status: number; body?: StoredReceipt; error?: string }> {
    const compositeKey = `${input.supplierId}::${input.externalReceiptRef}`;
    // Serialize concurrent transactions contending on uq_warehouse_receipts_supplier_external_ref
    while (this.inFlightIndexLocks.has(compositeKey)) {
      await this.inFlightIndexLocks.get(compositeKey);
    }
    let releaseLock!: () => void;
    const lockPromise = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    this.inFlightIndexLocks.set(compositeKey, lockPromise);
    try {
      const hash = fingerprint(input);
      const existing = this.bySupplierExternalRef.get(compositeKey);
      if (existing) {
        if (existing.hash !== hash) {
          return {
            status: 409,
            error: 'DUPLICATE_EXTERNAL_RECEIPT_CONFLICT',
          };
        }
        return { status: 200, body: existing.body };
      }
      // Simulated PostgreSQL INSERT latency while holding unique index lock
      await new Promise((resolve) => setTimeout(resolve, 10));
      const created: StoredReceipt = {
        receiptId: 'rcpt_20261209_0118',
        supplierId: input.supplierId,
        externalReceiptRef: input.externalReceiptRef,
        warehouseId: input.warehouseId,
        snapshotId: input.snapshotId,
        receivedQuantity: input.receivedQuantity,
        varianceQuantity: input.receivedQuantity - reportedQuantity,
        inventoryEligible: true,
      };
      this.receipts.push(created);
      this.bySupplierExternalRef.set(compositeKey, { hash, body: created });
      return { status: 201, body: created };
    } finally {
      this.inFlightIndexLocks.delete(compositeKey);
      releaseLock();
    }
  }
}
describe('Duplicate-Receipt Protection Concurrency Verification (Supplier-Scoped Identity)', () => {
  const basePayload: ReceiptInput = {
    idempotencyKey: 'idem_ndc_20261209_088',
    supplierId: 'sup_gvp_001',
    externalReceiptRef: 'ext_rcpt_20261209_088',
    warehouseId: 'wh_ndc_014',
    snapshotId: 'snap_20261209_0042',
    sku: 'sku_tomato_roma_crate',
    unit: 'crates',
    receivedQuantity: 210,
    receivedAt: '2026-12-09T11:15:00Z',
  };
  it('shows that an application-only pre-insert lookup on (supplier_id, external_receipt_ref) races under concurrent requests', async () => {
    const naiveStore = new NaiveApplicationOnlyReceiptStore();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => naiveStore.submit(basePayload, 240))
    );
    expect(naiveStore.receipts.length).toBeGreaterThan(1);
    expect(results.filter((r) => r.status === 201).length).toBe(10);
  });
  it('enforces a single inventory-eligible receipt for (supplier_id, external_receipt_ref) with 201/200/409 outcomes', async () => {
    const protectedStore = new ConstraintProtectedReceiptStore();
    const concurrentRequests = Array.from({ length: 10 }, (_, idx) => ({
      ...basePayload,
      idempotencyKey:
        idx < 5 ? 'idem_ndc_20261209_088' : `idem_ndc_instance_${idx}`,
    }));
    const responses = await Promise.all(
      concurrentRequests.map((req) => protectedStore.submit(req, 240))
    );
    // Exactly 1 receipt persisted and eligible for inventory processing
    expect(protectedStore.receipts).toHaveLength(1);
    expect(
      protectedStore.receipts.filter((r) => r.inventoryEligible)
    ).toHaveLength(1);
    expect(protectedStore.receipts[0]).toEqual({
      receiptId: 'rcpt_20261209_0118',
      supplierId: 'sup_gvp_001',
      externalReceiptRef: 'ext_rcpt_20261209_088',
      warehouseId: 'wh_ndc_014',
      snapshotId: 'snap_20261209_0042',
      receivedQuantity: 210,
      varianceQuantity: -30,
      inventoryEligible: true,
    });
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 200)).toHaveLength(9);
    // Conflicting duplicate on the same (supplier_id, external_receipt_ref) returns 409 Conflict
    // and does NOT create another receipt eligible for inventory processing
    const conflictResponse = await protectedStore.submit(
      {
        ...basePayload,
        idempotencyKey: 'idem_ndc_conflict_attempt',
        receivedQuantity: 195,
      },
      240
    );
    expect(conflictResponse.status).toBe(409);
    expect(conflictResponse.error).toBe('DUPLICATE_EXTERNAL_RECEIPT_CONFLICT');
    expect(protectedStore.receipts).toHaveLength(1);
    expect(
      protectedStore.receipts.filter((r) => r.inventoryEligible)
    ).toHaveLength(1);
  });
});
