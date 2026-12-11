export interface CreateStockSnapshotRecordInput {
  idempotencyKey?: string;
  sourceMessageId: string;
  sourceVersion: string;
  supplierId: string;
  warehouseId: string;
  sku: string;
  unit: string;
  reportedQuantity: number;
  submittedAt: string;
}
export interface StoredStockSnapshotRecord {
  snapshotId: string;
  sourceMessageId: string;
  sourceVersion: string;
  supplierId: string;
  warehouseId: string;
  sku: string;
  unit: string;
  reportedQuantity: number;
  submittedAt: string;
  status: 'PENDING_RECEIPT' | 'RECONCILED';
  persisted: boolean;
  persistenceMode: 'CONTRACT_PLACEHOLDER';
  createdAt: string;
}
export interface CreateWarehouseReceiptRecordInput {
  idempotencyKey?: string;
  sourceMessageId: string;
  supplierId: string;
  externalReceiptRef: string;
  warehouseId: string;
  snapshotId: string;
  sku: string;
  unit: string;
  receivedQuantity: number;
  receivedAt: string;
}
export interface StoredWarehouseReceiptRecord {
  receiptId: string;
  sourceMessageId: string;
  supplierId: string;
  externalReceiptRef: string;
  warehouseId: string;
  snapshotId: string;
  sku: string;
  unit: string;
  receivedQuantity: number;
  receivedAt: string;
  reconciliation: {
    reconciliationId: string;
    reportedQuantity: number;
    receivedQuantity: number;
    varianceQuantity: number;
    status: 'MATCHED' | 'DISCREPANCY_SHORTAGE' | 'DISCREPANCY_OVERAGE';
  };
  persisted: boolean;
  persistenceMode: 'CONTRACT_PLACEHOLDER';
  createdAt: string;
}
/**
 * PostgreSQL-oriented persistence boundary for stock snapshot intake.
 * Concrete pg implementations will map to `stock_snapshots` in the next sprint.
 */
export interface StockSnapshotRepository {
  saveSnapshot(input: CreateStockSnapshotRecordInput): Promise<StoredStockSnapshotRecord>;
}
/**
 * PostgreSQL-oriented persistence boundary for transactional receipt intake,
 * ledger effect posting, and reconciliation outcome persistence.
 */
export interface WarehouseReceiptRepository {
  saveReceiptWithReconciliation(
    input: CreateWarehouseReceiptRecordInput,
  ): Promise<StoredWarehouseReceiptRecord>;
}
export interface ExchangePersistenceBoundary {
  readonly snapshots: StockSnapshotRepository;
  readonly receipts: WarehouseReceiptRepository;
}
/**
 * Contract-placeholder persistence adapter used until PostgreSQL write adapters
 * are wired in the persistence sprint. Keeps SQL out of HTTP route handlers.
 */
export class PlaceholderExchangePersistence implements ExchangePersistenceBoundary {
  readonly snapshots: StockSnapshotRepository = {
    async saveSnapshot(input) {
      return {
        snapshotId: `snap_placeholder_${input.sourceMessageId}`,
        sourceMessageId: input.sourceMessageId,
        sourceVersion: input.sourceVersion,
        supplierId: input.supplierId,
        warehouseId: input.warehouseId,
        sku: input.sku,
        unit: input.unit,
        reportedQuantity: input.reportedQuantity,
        submittedAt: input.submittedAt,
        status: 'PENDING_RECEIPT',
        persisted: false,
        persistenceMode: 'CONTRACT_PLACEHOLDER',
        createdAt: '2026-12-09T06:30:02Z',
      };
    },
  };
  readonly receipts: WarehouseReceiptRepository = {
    async saveReceiptWithReconciliation(input) {
      return {
        receiptId: `rcpt_placeholder_${input.externalReceiptRef}`,
        sourceMessageId: input.sourceMessageId,
        supplierId: input.supplierId,
        externalReceiptRef: input.externalReceiptRef,
        warehouseId: input.warehouseId,
        snapshotId: input.snapshotId,
        sku: input.sku,
        unit: input.unit,
        receivedQuantity: input.receivedQuantity,
        receivedAt: input.receivedAt,
        reconciliation: {
          reconciliationId: `rec_placeholder_${input.externalReceiptRef}`,
          reportedQuantity: input.receivedQuantity,
          receivedQuantity: input.receivedQuantity,
          varianceQuantity: 0,
          status: 'MATCHED',
        },
        persisted: false,
        persistenceMode: 'CONTRACT_PLACEHOLDER',
        createdAt: '2026-12-09T11:15:01Z',
      };
    },
  };
}
