export const API_V1_PREFIX = '/api/v1' as const;
export const IDENTIFIER_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._:-]*$';
export const IDEMPOTENCY_KEY_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._:-]*$';
export const NON_BLANK_PATTERN = '\\S';
export const MAX_REPORTED_QUANTITY = 2147483647;
export const idempotencyHeadersSchema = {
  type: 'object',
  required: ['idempotency-key'],
  properties: {
    'idempotency-key': {
      type: 'string',
      minLength: 1,
      maxLength: 128,
      pattern: NON_BLANK_PATTERN,
    },
  },
} as const;
export const errorResponseSchema = {
  type: 'object',
  required: ['error'],
  additionalProperties: false,
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      additionalProperties: false,
      properties: {
        code: { type: 'string', minLength: 1 },
        message: { type: 'string', minLength: 1 },
      },
    },
  },
} as const;
export const createStockSnapshotBodySchema = {
  type: 'object',
  required: [
    'sourceMessageId',
    'sourceVersion',
    'supplierId',
    'warehouseId',
    'sku',
    'unit',
    'reportedQuantity',
    'submittedAt',
  ],
  additionalProperties: false,
  properties: {
    sourceMessageId: { type: 'string', minLength: 1, maxLength: 128, pattern: NON_BLANK_PATTERN },
    sourceVersion: { type: 'string', minLength: 1, maxLength: 64, pattern: NON_BLANK_PATTERN },
    supplierId: { type: 'string', minLength: 1, maxLength: 64, pattern: NON_BLANK_PATTERN },
    warehouseId: { type: 'string', minLength: 1, maxLength: 64, pattern: NON_BLANK_PATTERN },
    sku: { type: 'string', minLength: 1, maxLength: 64, pattern: NON_BLANK_PATTERN },
    unit: { type: 'string', minLength: 1, maxLength: 32, pattern: NON_BLANK_PATTERN },
    reportedQuantity: { type: 'integer', minimum: 0 },
    submittedAt: { type: 'string', format: 'date-time' },
  },
} as const;
export const stockSnapshotResponseSchema = {
  type: 'object',
  required: [
    'snapshotId',
    'sourceMessageId',
    'sourceVersion',
    'supplierId',
    'warehouseId',
    'sku',
    'unit',
    'reportedQuantity',
    'submittedAt',
    'status',
    'persisted',
    'persistenceMode',
    'createdAt',
  ],
  additionalProperties: false,
  properties: {
    snapshotId: { type: 'string', minLength: 1 },
    sourceMessageId: { type: 'string', minLength: 1 },
    sourceVersion: { type: 'string', minLength: 1 },
    supplierId: { type: 'string', minLength: 1 },
    warehouseId: { type: 'string', minLength: 1 },
    sku: { type: 'string', minLength: 1 },
    unit: { type: 'string', minLength: 1 },
    reportedQuantity: { type: 'integer', minimum: 0 },
    submittedAt: { type: 'string', format: 'date-time' },
    status: { type: 'string', enum: ['ACCEPTED_FOR_USE', 'ACCEPTED_REVIEW_REQUIRED', 'PENDING_RECEIPT', 'RECONCILED'] },
    qualityReasonCode: { type: 'string', enum: ['WITHIN_STALE_THRESHOLD', 'STALE_SNAPSHOT_SUBMISSION', 'ZERO_REPORTED_QUANTITY', 'FUTURE_SNAPSHOT_TIMESTAMP', 'NOT_ASSESSED'] },
    qualityAssessedAt: { type: 'string', format: 'date-time' },
    persisted: { type: 'boolean' },
    persistenceMode: { type: 'string', enum: ['CONTRACT_PLACEHOLDER', 'POSTGRES'] },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
} as const;
export const createStockSnapshotRouteSchema = {
  headers: idempotencyHeadersSchema,
  body: createStockSnapshotBodySchema,
  response: {
    200: stockSnapshotResponseSchema,
    201: stockSnapshotResponseSchema,
    400: errorResponseSchema,
    404: errorResponseSchema,
    409: errorResponseSchema,
    415: errorResponseSchema,
    422: errorResponseSchema,
    503: errorResponseSchema,
  },
} as const;
export const createWarehouseReceiptBodySchema = {
  type: 'object',
  required: [
    'sourceMessageId',
    'supplierId',
    'externalReceiptRef',
    'warehouseId',
    'snapshotId',
    'sku',
    'unit',
    'receivedQuantity',
    'receivedAt',
  ],
  additionalProperties: false,
  properties: {
    sourceMessageId: { type: 'string', minLength: 1, maxLength: 128 },
    supplierId: { type: 'string', minLength: 1, maxLength: 64 },
    externalReceiptRef: { type: 'string', minLength: 1, maxLength: 128 },
    warehouseId: { type: 'string', minLength: 1, maxLength: 64 },
    snapshotId: { type: 'string', minLength: 1, maxLength: 64 },
    sku: { type: 'string', minLength: 1, maxLength: 64 },
    unit: { type: 'string', minLength: 1, maxLength: 32 },
    receivedQuantity: { type: 'integer', minimum: 1 },
    receivedAt: { type: 'string', format: 'date-time' },
  },
} as const;
export const warehouseReceiptResponseSchema = {
  type: 'object',
  required: [
    'receiptId',
    'sourceMessageId',
    'supplierId',
    'externalReceiptRef',
    'warehouseId',
    'snapshotId',
    'sku',
    'unit',
    'receivedQuantity',
    'receivedAt',
    'reconciliation',
    'persisted',
    'persistenceMode',
    'createdAt',
  ],
  additionalProperties: false,
  properties: {
    receiptId: { type: 'string', minLength: 1 },
    sourceMessageId: { type: 'string', minLength: 1 },
    supplierId: { type: 'string', minLength: 1 },
    externalReceiptRef: { type: 'string', minLength: 1 },
    warehouseId: { type: 'string', minLength: 1 },
    snapshotId: { type: 'string', minLength: 1 },
    sku: { type: 'string', minLength: 1 },
    unit: { type: 'string', minLength: 1 },
    receivedQuantity: { type: 'integer', minimum: 1 },
    receivedAt: { type: 'string', format: 'date-time' },
    reconciliation: {
      type: 'object',
      required: [
        'reconciliationId',
        'reportedQuantity',
        'receivedQuantity',
        'varianceQuantity',
        'status',
      ],
      additionalProperties: false,
      properties: {
        reconciliationId: { type: 'string', minLength: 1 },
        reportedQuantity: { type: 'integer', minimum: 0 },
        receivedQuantity: { type: 'integer', minimum: 1 },
        varianceQuantity: { type: 'integer' },
        status: {
          type: 'string',
          enum: ['MATCHED', 'DISCREPANCY_SHORTAGE', 'DISCREPANCY_OVERAGE'],
        },
      },
    },
    persisted: { type: 'boolean' },
    persistenceMode: { type: 'string', enum: ['CONTRACT_PLACEHOLDER', 'POSTGRES'] },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
} as const;
export const createWarehouseReceiptRouteSchema = {
  headers: idempotencyHeadersSchema,
  body: createWarehouseReceiptBodySchema,
  response: {
    200: warehouseReceiptResponseSchema,
    201: warehouseReceiptResponseSchema,
    400: errorResponseSchema,
    404: errorResponseSchema,
    409: errorResponseSchema,
    415: errorResponseSchema,
    422: errorResponseSchema,
    503: errorResponseSchema,
  },
} as const;
export const getStockSnapshotParamsSchema = {
  type: 'object',
  required: ['snapshotId'],
  additionalProperties: false,
  properties: {
    snapshotId: { type: 'string', minLength: 1, maxLength: 64, pattern: NON_BLANK_PATTERN },
  },
} as const;
export const getStockSnapshotRouteSchema = {
  params: getStockSnapshotParamsSchema,
  response: {
    200: stockSnapshotResponseSchema,
    400: errorResponseSchema,
    404: errorResponseSchema,
    503: errorResponseSchema,
  },
} as const;