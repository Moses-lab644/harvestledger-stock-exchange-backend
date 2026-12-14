import { DependencyUnavailableAppError, NotFoundAppError, ValidationAppError } from '../errors/app-error.js';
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
export class ExchangeApplicationService {
  private readonly snapshotKeys = new InMemoryIdempotencyRegistry<StoredStockSnapshotRecord>();
  constructor(private readonly persistence: ExchangePersistenceBoundary) {}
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
  async getStockSnapshotById(snapshotId: string): Promise<StoredStockSnapshotRecord> {
    if (!this.persistence.snapshots.findSnapshotById) {
      throw new DependencyUnavailableAppError('Snapshot lookup repository is not configured');
    }
    const found = await this.persistence.snapshots.findSnapshotById(snapshotId);
    if (!found) {
      throw new NotFoundAppError(`Stock snapshot '${snapshotId}' was not found`);
    }
    return found;
  }
  async recordWarehouseReceipt(
    command: CreateWarehouseReceiptRecordInput,
  ): Promise<StoredWarehouseReceiptRecord> {
    return this.persistence.receipts.saveReceiptWithReconciliation(command);
  }
}