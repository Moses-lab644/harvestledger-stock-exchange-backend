import {
  CreateStockSnapshotRecordInput,
  CreateWarehouseReceiptRecordInput,
  ExchangePersistenceBoundary,
  StoredStockSnapshotRecord,
  StoredWarehouseReceiptRecord,
} from '../persistence/exchange-repository.js';
/**
 * Application service owning stock-snapshot and warehouse-receipt workflows.
 * Depends solely on the ExchangePersistenceBoundary interface so domain workflows
 * can be tested independently of Fastify HTTP transport.
 */
export class ExchangeApplicationService {
  constructor(private readonly persistence: ExchangePersistenceBoundary) {}
  async recordStockSnapshot(
    command: CreateStockSnapshotRecordInput,
  ): Promise<StoredStockSnapshotRecord> {
    return this.persistence.snapshots.saveSnapshot(command);
  }
  async recordWarehouseReceipt(
    command: CreateWarehouseReceiptRecordInput,
  ): Promise<StoredWarehouseReceiptRecord> {
    return this.persistence.receipts.saveReceiptWithReconciliation(command);
  }
}
