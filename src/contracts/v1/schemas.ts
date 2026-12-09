export const API_V1_PREFIX = '/api/v1' as const;
export const idempotencyHeadersSchema = {
  type: 'object',
  required: ['idempotency-key'],
  properties: {
    'idempotency-key': {
      type: 'string',
      minLength: 1,
      maxLength: 128,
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
export const createSupplierSnapshotBodySchema = {
  type: 'object',
  required: [
    'sourceMessageId',
    'supplierId',
    'warehouseId',
    'sku',
    'unit',
    'reportedQuantity',
    'submittedAt',
  ],
  additionalProperties: false,
  properties: {
    sourceMessageId: { type: 'string', minLength: 1, maxLength: 128 },
    supplierId: { type: 'string', minLength: 1, maxLength: 64 },
    warehouseId: { type: 'string', minLength: 1, maxLength: 64 },
    sku: { type: 'string', minLength: 1, maxLength: 64 },
    unit: { type: 'string', minLength: 1, maxLength: 32 },
    reportedQuantity: { type: 'integer', minimum: 0 },
    submittedAt: { type: 'string', format: 'date-time' },
  },
} as const;
export const supplierSnapshotResponseSchema = {
  type: 'object',
  required: [
    'snapshotId',
    'sourceMessageId',
    'supplierId',
    'warehouseId',
    'sku',
    'unit',
    'reportedQuantity',
    'submittedAt',
    'status',
    'createdAt',
  ],
  additionalProperties: false,
  properties: {
    snapshotId: { type: 'string', minLength: 1 },
    sourceMessageId: { type: 'string', minLength: 1 },
    supplierId: { type: 'string', minLength: 1 },
    warehouseId: { type: 'string', minLength: 1 },
    sku: { type: 'string', minLength: 1 },
    unit: { type: 'string', minLength: 1 },
    reportedQuantity: { type: 'integer', minimum: 0 },
    submittedAt: { type: 'string', format: 'date-time' },
    status: { type: 'string', enum: ['PENDING_RECEIPT', 'RECONCILED'] },
    createdAt: { type: 'string', format: 'date-time' },
  },
} as const;
export const createSupplierSnapshotRouteSchema = {
  headers: idempotencyHeadersSchema,
  body: createSupplierSnapshotBodySchema,
  response: {
    200: supplierSnapshotResponseSchema,
    201: supplierSnapshotResponseSchema,
    400: errorResponseSchema,
    404: errorResponseSchema,
    409: errorResponseSchema,
    422: errorResponseSchema,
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
    receivedQuantity: { type: 'integer', minimum: 0 },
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
    receivedQuantity: { type: 'integer', minimum: 0 },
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
        receivedQuantity: { type: 'integer', minimum: 0 },
        varianceQuantity: { type: 'integer' },
        status: {
          type: 'string',
          enum: ['MATCHED', 'DISCREPANCY_SHORTAGE', 'DISCREPANCY_OVERAGE'],
        },
      },
    },
    createdAt: { type: 'string', format: 'date-time' },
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
    422: errorResponseSchema,
  },
} as const;
