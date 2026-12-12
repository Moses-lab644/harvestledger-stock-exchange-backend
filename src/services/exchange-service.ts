import { ValidationAppError } from '../errors/app-error.js';
import {
  CreateStockSnapshotRecordInput,
  CreateWarehouseReceiptRecordInput,
  ExchangePersistenceBoundary,
  StoredStockSnapshotRecord,
  StoredWarehouseReceiptRecord,
} from '../persistence/exchange-repository.js';
import { InMemoryIdempotencyRegistry, fingerprintPayload } from './idempotency.js';
export interface AcceptedStockSnapshot {
  record: StoredStockSnapshotRecord;
  replayed: boolean;
}
/**
 * Application service owning stock-snapshot and warehouse-receipt workflows.
 * Depends solely on the ExchangePersistenceBoundary interface so domain workflows
 * can be tested independently of Fastify HTTP transport.
 */
export class ExchangeApplicationService {
  private readonly snapshotKeys = new InMemoryIdempotencyRegistry<StoredStockSnapshotRecord>();
  constructor(private readonly persistence: ExchangePersistenceBoundary) {}
  /**
   * Same key + same payload replays the original record; same key + different
   * payload is rejected before anything is written.
   */
  async acceptStockSnapshot(command: CreateStockSnapshotRecordInput): Promise<AcceptedStockSnapshot> {
    const key = command.idempotencyKey?.trim();
    if (!key) {
      throw new ValidationAppError('Idempotency-Key header is required');
    }
    if (this.persistence.snapshots.saveSnapshotIdempotent) {
      return this.persistence.snapshots.saveSnapshotIdempotent({
        ...command,
        idempotencyKey: key,
      });
    }
    const fingerprint = fingerprintPayload({ ...command, idempotencyKey: undefined });
    const { result, replayed } = await this.snapshotKeys.execute('stock-snapshots', key, fingerprint, () =>
      this.persistence.snapshots.saveSnapshot(command),
    );
    return { record: result, replayed };
  }
  async recordStockSnapshot(
    command: CreateStockSnapshotRecordInput,
  ): Promise<StoredStockSnapshotRecord> {
    return (await this.acceptStockSnapshot(command)).record;
  }
  async recordWarehouseReceipt(
    command: CreateWarehouseReceiptRecordInput,
  ): Promise<StoredWarehouseReceiptRecord> {
    return this.persistence.receipts.saveReceiptWithReconciliation(command);
  }
}