import { errorResponseSchema } from './schemas.js';
export const v1CorrelationHeadersSchema = {
  type: 'object',
  properties: {
    'x-request-id': {
      type: 'string',
      minLength: 1,
      maxLength: 128,
      pattern: '^\\S+$',
    },
  },
} as const;
export const v1HealthResponseSchema = {
  type: 'object',
  required: [
    'status',
    'service',
    'apiVersion',
    'requestId',
    'liveness',
    'readiness',
    'timestamp',
  ],
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['ok'] },
    service: { type: 'string', enum: ['harvestledger-exchange-api'] },
    apiVersion: { type: 'string', enum: ['v1'] },
    requestId: { type: 'string', minLength: 1 },
    liveness: {
      type: 'object',
      required: ['status'],
      additionalProperties: false,
      properties: {
        status: { type: 'string', enum: ['alive'] },
      },
    },
    readiness: {
      type: 'object',
      required: ['status', 'httpReady', 'databaseChecked', 'reason'],
      additionalProperties: false,
      properties: {
        status: { type: 'string', enum: ['http_ready_only'] },
        httpReady: { type: 'boolean', enum: [true] },
        databaseChecked: { type: 'boolean', enum: [false] },
        reason: { type: 'string', minLength: 1 },
      },
    },
    timestamp: { type: 'string', format: 'date-time' },
  },
} as const;
export const v1HealthNotReadyResponseSchema = {
  type: 'object',
  required: [
    'status',
    'service',
    'apiVersion',
    'requestId',
    'liveness',
    'readiness',
    'timestamp',
  ],
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['not_ready'] },
    service: { type: 'string', enum: ['harvestledger-exchange-api'] },
    apiVersion: { type: 'string', enum: ['v1'] },
    requestId: { type: 'string', minLength: 1 },
    liveness: {
      type: 'object',
      required: ['status'],
      additionalProperties: false,
      properties: {
        status: { type: 'string', enum: ['alive'] },
      },
    },
    readiness: {
      type: 'object',
      required: ['status', 'httpReady', 'databaseChecked', 'reason'],
      additionalProperties: false,
      properties: {
        status: { type: 'string', enum: ['not_ready'] },
        httpReady: { type: 'boolean', enum: [true] },
        databaseChecked: { type: 'boolean', enum: [true] },
        reason: { type: 'string', minLength: 1 },
      },
    },
    timestamp: { type: 'string', format: 'date-time' },
  },
} as const;
export const v1DiscoveryResponseSchema = {
  type: 'object',
  required: ['service', 'apiVersion', 'requestId', 'endpoints'],
  additionalProperties: false,
  properties: {
    service: { type: 'string', enum: ['harvestledger-exchange-api'] },
    apiVersion: { type: 'string', enum: ['v1'] },
    requestId: { type: 'string', minLength: 1 },
    endpoints: {
      type: 'object',
      required: ['health', 'stockSnapshots', 'warehouseReceipts'],
      additionalProperties: false,
      properties: {
        health: { type: 'string', minLength: 1 },
        stockSnapshots: { type: 'string', minLength: 1 },
        warehouseReceipts: { type: 'string', minLength: 1 },
      },
    },
  },
} as const;
export const getV1HealthRouteSchema = {
  headers: v1CorrelationHeadersSchema,
  response: {
    200: v1HealthResponseSchema,
    400: errorResponseSchema,
    500: errorResponseSchema,
    503: v1HealthNotReadyResponseSchema,
  },
} as const;
export const getV1DiscoveryRouteSchema = {
  headers: v1CorrelationHeadersSchema,
  response: {
    200: v1DiscoveryResponseSchema,
    400: errorResponseSchema,
    500: errorResponseSchema,
  },
} as const;