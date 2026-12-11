export type InventoryEffectType = 'RECEIPT_INTAKE' | 'ADJUSTMENT_REVERSAL';
export type InventoryEffectStatus = 'PENDING_POSTING' | 'POSTED' | 'REVERSED';
export type ReconciliationOutcomeStatus =
  | 'MATCHED'
  | 'DISCREPANCY_SHORTAGE'
  | 'DISCREPANCY_OVERAGE';
export type ReconciliationProcessingState =
  | 'PENDING_RECONCILIATION'
  | 'COMPLETED'
  | 'FAILED';
export type ReconciliationFollowUpStatus =
  | 'NOT_REQUIRED'
  | 'OPEN'
  | 'IN_REVIEW'
  | 'RESOLVED';
export interface InventoryEffectRecord {
  ledgerEntryId: string;
  receiptId: string;
  warehouseId: string;
  sku: string;
  unit: string;
  quantityDelta: number;
  effectType: InventoryEffectType;
  effectStatus: InventoryEffectStatus;
  sourceMessageId: string;
  postedAt: string;
  createdAt: string;
  updatedAt: string;
}
export interface ReconciliationResultRecord {
  reconciliationId: string;
  receiptId: string;
  snapshotId: string;
  reportedQuantity: number;
  receivedQuantity: number;
  varianceQuantity: number;
  status: ReconciliationOutcomeStatus;
  processingState: ReconciliationProcessingState;
  followUpStatus: ReconciliationFollowUpStatus;
  failureReason?: string | null;
  reconciledAt: string;
  createdAt: string;
  updatedAt: string;
}
export type ReceiptAuditSummaryState =
  | 'RECEIPT_ACCEPTED_EFFECT_MISSING'
  | 'EFFECT_PENDING_POSTING'
  | 'EFFECT_POSTED_RECONCILIATION_PENDING'
  | 'RECONCILIATION_FAILED'
  | 'FULLY_RECONCILED';
export function buildInventoryEffectRecord(input: {
  ledgerEntryId: string;
  receiptId: string;
  warehouseId: string;
  sku: string;
  unit: string;
  quantityDelta: number;
  effectType?: InventoryEffectType;
  sourceMessageId: string;
  effectStatus?: InventoryEffectStatus;
  postedAt: string;
  createdAt?: string;
  updatedAt?: string;
}): InventoryEffectRecord {
  const effectType = input.effectType ?? 'RECEIPT_INTAKE';
  if (!Number.isInteger(input.quantityDelta) || input.quantityDelta === 0) {
    throw new Error('Inventory effect quantityDelta must be a non-zero integer.');
  }
  if (effectType === 'RECEIPT_INTAKE' && input.quantityDelta < 1) {
    throw new Error('RECEIPT_INTAKE quantityDelta must be positive (> 0).');
  }
  if (effectType === 'ADJUSTMENT_REVERSAL' && input.quantityDelta > -1) {
    throw new Error('ADJUSTMENT_REVERSAL quantityDelta must be negative (< 0).');
  }
  return {
    ledgerEntryId: input.ledgerEntryId,
    receiptId: input.receiptId,
    warehouseId: input.warehouseId,
    sku: input.sku,
    unit: input.unit,
    quantityDelta: input.quantityDelta,
    effectType,
    effectStatus: input.effectStatus ?? 'POSTED',
    sourceMessageId: input.sourceMessageId,
    postedAt: input.postedAt,
    createdAt: input.createdAt ?? input.postedAt,
    updatedAt: input.updatedAt ?? input.postedAt,
  };
}
export function evaluateReconciliation(input: {
  reconciliationId: string;
  receiptId: string;
  snapshotId: string;
  reportedQuantity: number;
  receivedQuantity: number;
  reconciledAt: string;
  createdAt?: string;
  updatedAt?: string;
}): ReconciliationResultRecord {
  if (!Number.isInteger(input.reportedQuantity) || input.reportedQuantity < 0) {
    throw new Error('reportedQuantity must be a non-negative integer (>= 0).');
  }
  if (!Number.isInteger(input.receivedQuantity) || input.receivedQuantity < 1) {
    throw new Error('receivedQuantity must be a positive integer (>= 1).');
  }
  const varianceQuantity = input.receivedQuantity - input.reportedQuantity;
  const status: ReconciliationOutcomeStatus =
    varianceQuantity === 0
      ? 'MATCHED'
      : varianceQuantity < 0
        ? 'DISCREPANCY_SHORTAGE'
        : 'DISCREPANCY_OVERAGE';
  const followUpStatus: ReconciliationFollowUpStatus =
    status === 'MATCHED' ? 'NOT_REQUIRED' : 'OPEN';
  return {
    reconciliationId: input.reconciliationId,
    receiptId: input.receiptId,
    snapshotId: input.snapshotId,
    reportedQuantity: input.reportedQuantity,
    receivedQuantity: input.receivedQuantity,
    varianceQuantity,
    status,
    processingState: 'COMPLETED',
    followUpStatus,
    failureReason: null,
    reconciledAt: input.reconciledAt,
    createdAt: input.createdAt ?? input.reconciledAt,
    updatedAt: input.updatedAt ?? input.reconciledAt,
  };
}
export function inspectReceiptProcessingState(
  receiptAccepted: boolean,
  effect: Pick<InventoryEffectRecord, 'effectStatus'> | null,
  reconciliation: Pick<ReconciliationResultRecord, 'processingState'> | null
): ReceiptAuditSummaryState {
  if (!receiptAccepted || !effect) {
    return 'RECEIPT_ACCEPTED_EFFECT_MISSING';
  }
  if (effect.effectStatus === 'PENDING_POSTING') {
    return 'EFFECT_PENDING_POSTING';
  }
  if (!reconciliation || reconciliation.processingState === 'PENDING_RECONCILIATION') {
    return 'EFFECT_POSTED_RECONCILIATION_PENDING';
  }
  if (reconciliation.processingState === 'FAILED') {
    return 'RECONCILIATION_FAILED';
  }
  return 'FULLY_RECONCILED';
}
