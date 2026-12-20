import {
  DEFAULT_SNAPSHOT_FUTURE_SKEW_MINUTES,
  DEFAULT_SNAPSHOT_MAX_AGE_MINUTES,
  SnapshotQualityPolicyConfig,
} from '../config/app-config.js';
import {
  DependencyUnavailableAppError,
  NotFoundAppError,
  UnprocessableDomainAppError,
  ValidationAppError,
} from '../errors/app-error.js';
import {
  CreateStockSnapshotRecordInput,
  CreateWarehouseReceiptRecordInput,
  ExchangePersistenceBoundary,
  SnapshotProcessingStatus,
  SnapshotQualityReasonCode,
  StoredStockSnapshotRecord,
  StoredWarehouseReceiptRecord,
} from '../persistence/exchange-repository.js';
import { InMemoryIdempotencyRegistry, fingerprintPayload } from './idempotency.js';
export interface AcceptedStockSnapshot {
  record: StoredStockSnapshotRecord;
  replayed: boolean;
}
export interface ExchangeServiceOptions {
  snapshotPolicy?: SnapshotQualityPolicyConfig;
  now?: () => Date;
}
export interface SnapshotQualityAssessment {
  status: SnapshotProcessingStatus;
  qualityReasonCode: SnapshotQualityReasonCode;
  qualityAssessedAt: string;
}
export class ExchangeApplicationService {
  private readonly snapshotKeys = new InMemoryIdempotencyRegistry<StoredStockSnapshotRecord>();
  private readonly maxSnapshotAgeMinutes: number;
  private readonly maxFutureSkewMinutes: number;
  private readonly now: () => Date;
  constructor(
    private readonly persistence: ExchangePersistenceBoundary,
    options: ExchangeServiceOptions = {},
  ) {
    this.maxSnapshotAgeMinutes =
      options.snapshotPolicy?.maxAgeMinutes ?? DEFAULT_SNAPSHOT_MAX_AGE_MINUTES;
    this.maxFutureSkewMinutes =
      options.snapshotPolicy?.maxFutureSkewMinutes ?? DEFAULT_SNAPSHOT_FUTURE_SKEW_MINUTES;
    this.now = options.now ?? (() => new Date());
  }
  assessSnapshotQuality(command: CreateStockSnapshotRecordInput): SnapshotQualityAssessment {
    const assessedAt = this.now();
    const qualityAssessedAt = assessedAt.toISOString();
    const submittedMs = Date.parse(command.submittedAt);
    if (
      Number.isFinite(submittedMs) &&
      submittedMs - assessedAt.getTime() > this.maxFutureSkewMinutes * 60_000
    ) {
      throw new UnprocessableDomainAppError(
        `Snapshot submittedAt (${command.submittedAt}) exceeds the maximum allowed future clock skew of ${this.maxFutureSkewMinutes} minute(s) relative to assessment time (${qualityAssessedAt})`,
        'FUTURE_SNAPSHOT_TIMESTAMP',
      );
    }
    if (command.reportedQuantity === 0) {
      return {
        status: 'ACCEPTED_REVIEW_REQUIRED',
        qualityReasonCode: 'ZERO_REPORTED_QUANTITY',
        qualityAssessedAt,
      };
    }
    if (
      Number.isFinite(submittedMs) &&
      assessedAt.getTime() - submittedMs > this.maxSnapshotAgeMinutes * 60_000
    ) {
      return {
        status: 'ACCEPTED_REVIEW_REQUIRED',
        qualityReasonCode: 'STALE_SNAPSHOT_SUBMISSION',
        qualityAssessedAt,
      };
    }
    return {
      status: 'ACCEPTED_FOR_USE',
      qualityReasonCode: 'WITHIN_STALE_THRESHOLD',
      qualityAssessedAt,
    };
  }
  async acceptStockSnapshot(command: CreateStockSnapshotRecordInput): Promise<AcceptedStockSnapshot> {
    const key = command.idempotencyKey?.trim();
    if (!key) {
      throw new ValidationAppError('Idempotency-Key header is required');
    }
    const assessment = this.assessSnapshotQuality(command);
    const enrichedCommand: CreateStockSnapshotRecordInput = {
      ...command,
      idempotencyKey: key,
      status: command.status ?? assessment.status,
      qualityReasonCode: command.qualityReasonCode ?? assessment.qualityReasonCode,
      qualityAssessedAt: command.qualityAssessedAt ?? assessment.qualityAssessedAt,
    };
    if (this.persistence.snapshots.saveSnapshotIdempotent) {
      return this.persistence.snapshots.saveSnapshotIdempotent(enrichedCommand);
    }
    const fingerprint = fingerprintPayload({ ...command, idempotencyKey: undefined });
    const { result, replayed } = await this.snapshotKeys.execute('stock-snapshots', key, fingerprint, () =>
      this.persistence.snapshots.saveSnapshot(enrichedCommand),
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
