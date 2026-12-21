export type SnapshotProcessingStatus =
  | 'ACCEPTED_FOR_USE'
  | 'ACCEPTED_REVIEW_REQUIRED'
  | 'PENDING_RECEIPT'
  | 'RECONCILED';
export type SnapshotQualityReasonCode =
  | 'WITHIN_STALE_THRESHOLD'
  | 'STALE_SNAPSHOT_SUBMISSION'
  | 'ZERO_REPORTED_QUANTITY'
  | 'FUTURE_SNAPSHOT_TIMESTAMP'
  | 'NOT_ASSESSED';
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
  status?: SnapshotProcessingStatus;
  qualityReasonCode?: SnapshotQualityReasonCode;
  qualityAssessedAt?: string;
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
  status: SnapshotProcessingStatus;
  qualityReasonCode?: SnapshotQualityReasonCode;
  qualityAssessedAt?: string;
  persisted: boolean;
  persistenceMode: 'CONTRACT_PLACEHOLDER' | 'POSTGRES';
  createdAt: string;
  updatedAt?: string;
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
  persistenceMode: 'CONTRACT_PLACEHOLDER' | 'POSTGRES';
  createdAt: string;
  updatedAt?: string;
}
/**
 * PostgreSQL-oriented persistence boundary for stock snapshot intake.
 * Concrete pg implementations will map to `stock_snapshots` in the next sprint.
 */
export interface StockSnapshotRepository {
  saveSnapshot(input: CreateStockSnapshotRecordInput): Promise<StoredStockSnapshotRecord>;
  saveSnapshotIdempotent?(input: CreateStockSnapshotRecordInput): Promise<{ record: StoredStockSnapshotRecord; replayed: boolean }>;
  findSnapshotById?(snapshotId: string): Promise<StoredStockSnapshotRecord | null>;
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
    async saveSnapshot() {
      throw new DependencyUnavailableAppError(
        'Durable PostgreSQL persistence is required to accept stock snapshots',
      );
    },
    async saveSnapshotIdempotent() {
      throw new DependencyUnavailableAppError(
        'Durable PostgreSQL persistence is required to accept stock snapshots',
      );
    },
    async findSnapshotById() {
      throw new DependencyUnavailableAppError(
        'Durable PostgreSQL persistence is required to read stock snapshots',
      );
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
import { randomUUID } from 'node:crypto';
import { ConflictAppError, DependencyUnavailableAppError, IdempotencyKeyReusedAppError, UnprocessableDomainAppError } from '../errors/app-error.js';
import { fingerprintPayload } from '../services/idempotency.js';
import { PostgresPoolLike } from './postgres-pool.js';
interface SqlClientLike {
  query(sql: string, params?: unknown[]): Promise<{ rows?: Record<string, unknown>[] }>;
  release?: () => void;
}
interface ConnectablePoolLike extends PostgresPoolLike {
  connect?: () => Promise<SqlClientLike>;
}
const SNAPSHOT_ENDPOINT = 'POST /api/v1/stock-snapshots';
export class PostgresExchangePersistence implements ExchangePersistenceBoundary {
  readonly snapshots: StockSnapshotRepository;
  readonly receipts: WarehouseReceiptRepository;
  constructor(private readonly pool: ConnectablePoolLike) {
    this.snapshots = {
      saveSnapshot: async (input) => (await this.persistSnapshot(input)).record,
      saveSnapshotIdempotent: async (input) => this.persistSnapshot(input),
      findSnapshotById: async (snapshotId) => this.lookupSnapshotById(snapshotId),
    };
    this.receipts = new PlaceholderExchangePersistence().receipts;
  }
  private async persistSnapshot(input: CreateStockSnapshotRecordInput): Promise<{ record: StoredStockSnapshotRecord; replayed: boolean }> {
    const idempotencyKey = input.idempotencyKey?.trim();
    const fingerprint = fingerprintPayload({ sourceMessageId: input.sourceMessageId, sourceVersion: input.sourceVersion, supplierId: input.supplierId, warehouseId: input.warehouseId, sku: input.sku, unit: input.unit, reportedQuantity: input.reportedQuantity, submittedAt: input.submittedAt });
    let client: SqlClientLike;
    try {
      client = this.pool.connect
        ? await this.pool.connect()
        : { query: (sql, params) => this.pool.query(sql, params) as Promise<{ rows?: Record<string, unknown>[] }> };
    } catch (err) {
      if (err && typeof err === 'object' && !(err instanceof Error && 'statusCode' in err)) {
        (err as { operation?: string }).operation = 'PostgresExchangePersistence.persistSnapshot';
      }
      throw err;
    }
    try {
      await client.query('BEGIN');
      if (idempotencyKey) {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${SNAPSHOT_ENDPOINT}:${idempotencyKey}`]);
        const existingRes = await client.query(
          'SELECT endpoint, request_fingerprint, response_body FROM idempotency_records WHERE idempotency_key = $1 FOR UPDATE',
          [idempotencyKey],
        );
        const existing = existingRes.rows?.[0];
        if (existing) {
          if (existing.endpoint !== SNAPSHOT_ENDPOINT || String(existing.request_fingerprint).trim() !== fingerprint) {
            throw new IdempotencyKeyReusedAppError(`Idempotency key reused with a different payload on ${SNAPSHOT_ENDPOINT}`);
          }
          await client.query('COMMIT');
          const stored = typeof existing.response_body === 'string'
            ? (JSON.parse(existing.response_body) as StoredStockSnapshotRecord)
            : (existing.response_body as StoredStockSnapshotRecord);
          return { record: stored, replayed: true };
        }
      }
      if (!input.status || !input.qualityReasonCode || input.qualityReasonCode === 'NOT_ASSESSED' || !input.qualityAssessedAt) {
        throw new UnprocessableDomainAppError(
          'Stock snapshot persistence requires a completed quality assessment (status, qualityReasonCode, and qualityAssessedAt)',
          'chk_snapshots_quality_status_reason_pair',
        );
      }
      const snapshotId = `snap_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
      const ins = await client.query(
        `INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at, status, quality_reason_code, quality_assessed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10, $11, $12::timestamptz)
         RETURNING snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at, status, quality_reason_code, quality_assessed_at, created_at, updated_at`,
        [snapshotId, input.supplierId, input.sku, input.sourceMessageId, input.sourceVersion, input.warehouseId, input.unit, input.reportedQuantity, input.submittedAt, input.status, input.qualityReasonCode, input.qualityAssessedAt],
      );
      const row = ins.rows?.[0];
      if (!row) throw new Error('Failed to insert stock_snapshots row');
      const record: StoredStockSnapshotRecord = {
        snapshotId: String(row.snapshot_id),
        sourceMessageId: String(row.source_message_id),
        sourceVersion: String(row.source_version),
        supplierId: String(row.supplier_id),
        warehouseId: String(row.warehouse_id),
        sku: String(row.sku),
        unit: String(row.unit),
        reportedQuantity: Number(row.reported_quantity),
        submittedAt: row.submitted_at instanceof Date ? row.submitted_at.toISOString() : String(row.submitted_at),
        status: row.status as SnapshotProcessingStatus,
        qualityReasonCode: row.quality_reason_code ? (String(row.quality_reason_code) as SnapshotQualityReasonCode) : undefined,
        qualityAssessedAt: row.quality_assessed_at ? (row.quality_assessed_at instanceof Date ? row.quality_assessed_at.toISOString() : String(row.quality_assessed_at)) : undefined,
        persisted: true,
        persistenceMode: 'POSTGRES',
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        updatedAt: row.updated_at ? (row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at)) : undefined,
      };
      if (idempotencyKey) {
        await client.query(
          'INSERT INTO idempotency_records (idempotency_key, endpoint, request_fingerprint, response_status, response_body, resource_id) VALUES ($1, $2, $3, 201, $4::jsonb, $5)',
          [idempotencyKey, SNAPSHOT_ENDPOINT, fingerprint, JSON.stringify(record), record.snapshotId],
        );
      }
      await client.query('COMMIT');
      return { record, replayed: false };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      const pgErr = err as { code?: string; constraint?: string };
      if (pgErr?.code === '23505') throw new ConflictAppError('A stock snapshot with this sourceMessageId already exists for the supplier', pgErr.constraint);
      if (pgErr?.code === '23503') throw new UnprocessableDomainAppError('Unknown supplierId, warehouseId, sku, or unauthorized supplier-product pairing', pgErr.constraint);
      if (pgErr?.code === '22003' || pgErr?.code === '23514') throw new UnprocessableDomainAppError('Stock snapshot violates database domain invariants', pgErr.constraint);
      if (err && typeof err === 'object' && !(err instanceof Error && 'statusCode' in err)) {
        (err as { operation?: string }).operation = 'PostgresExchangePersistence.persistSnapshot';
      }
      throw err;
    } finally {
      client.release?.();
    }
  }
  private async lookupSnapshotById(snapshotId: string): Promise<StoredStockSnapshotRecord | null> {
    let res: { rows?: Record<string, unknown>[] };
    try {
      res = (await this.pool.query(
      `SELECT snapshot_id, supplier_id, sku, source_message_id, source_version,
              warehouse_id, unit, reported_quantity, submitted_at, status, quality_reason_code, quality_assessed_at, created_at, updated_at
       FROM stock_snapshots
       WHERE snapshot_id = $1`,
      [snapshotId],
    )) as { rows?: Record<string, unknown>[] };
    } catch (err) {
      if (err && typeof err === 'object') {
        (err as { operation?: string }).operation = 'PostgresExchangePersistence.lookupSnapshotById';
      }
      throw err;
    }
    const row = res.rows?.[0];
    if (!row) {
      return null;
    }
    return {
      snapshotId: String(row.snapshot_id),
      sourceMessageId: String(row.source_message_id),
      sourceVersion: String(row.source_version),
      supplierId: String(row.supplier_id),
      warehouseId: String(row.warehouse_id),
      sku: String(row.sku),
      unit: String(row.unit),
      reportedQuantity: Number(row.reported_quantity),
      submittedAt: row.submitted_at instanceof Date ? row.submitted_at.toISOString() : String(row.submitted_at),
      status: row.status as SnapshotProcessingStatus,
        qualityReasonCode: row.quality_reason_code ? (String(row.quality_reason_code) as SnapshotQualityReasonCode) : undefined,
        qualityAssessedAt: row.quality_assessed_at ? (row.quality_assessed_at instanceof Date ? row.quality_assessed_at.toISOString() : String(row.quality_assessed_at)) : undefined,
      persisted: true,
      persistenceMode: 'POSTGRES',
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        updatedAt: row.updated_at ? (row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at)) : undefined,
    };
  }
}