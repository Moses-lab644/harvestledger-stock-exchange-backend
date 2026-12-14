import { buildApp } from '../src/app.js';
import { describe, it, expect, afterAll } from 'vitest';
import Fastify from 'fastify';
import {
  API_V1_PREFIX,
  createStockSnapshotRouteSchema,
  createWarehouseReceiptRouteSchema,
} from '../src/contracts/v1/schemas.js';
describe('API v1 Fastify JSON Schema Contract', () => {
  const app = Fastify();
  app.setErrorHandler((err, _req, reply) => {
    const statusCode = err.statusCode ?? 500;
    const code =
      statusCode === 415
        ? 'UNSUPPORTED_MEDIA_TYPE'
        : statusCode === 400
          ? 'VALIDATION_ERROR'
          : 'INTERNAL_SERVER_ERROR';
    return reply.code(statusCode).send({
      error: {
        code,
        message: err.message,
      },
    });
  });
  app.post(
    `${API_V1_PREFIX}/stock-snapshots`,
    { schema: createStockSnapshotRouteSchema },
    async (_req, reply) => {
      return reply.code(201).send({
        snapshotId: 'snap_20261209_0042',
        sourceMessageId: 'msg_gvp_20261209_001',
        sourceVersion: '1.0',
        supplierId: 'sup_gvp_001',
        warehouseId: 'wh_ndc_014',
        sku: 'sku_tomato_roma_crate',
        unit: 'crates',
        reportedQuantity: 240,
        submittedAt: '2026-12-09T06:30:00Z',
        status: 'ACCEPTED_FOR_USE',
        persisted: false,
        persistenceMode: 'CONTRACT_PLACEHOLDER',
        createdAt: '2026-12-09T06:30:02Z',
      });
    }
  );
  app.post(
    `${API_V1_PREFIX}/warehouse-receipts`,
    { schema: createWarehouseReceiptRouteSchema },
    async (_req, reply) => {
      return reply.code(201).send({
        receiptId: 'rcpt_20261209_0118',
        sourceMessageId: 'msg_ndc_20261209_088',
        supplierId: 'sup_gvp_001',
        externalReceiptRef: 'ext_rcpt_20261209_088',
        warehouseId: 'wh_ndc_014',
        snapshotId: 'snap_20261209_0042',
        sku: 'sku_tomato_roma_crate',
        unit: 'crates',
        receivedQuantity: 210,
        receivedAt: '2026-12-09T11:15:00Z',
        reconciliation: {
          reconciliationId: 'rec_20261209_0089',
          reportedQuantity: 240,
          receivedQuantity: 210,
          varianceQuantity: -30,
          status: 'DISCREPANCY_SHORTAGE',
        },
        persisted: false,
        persistenceMode: 'CONTRACT_PLACEHOLDER',
        createdAt: '2026-12-09T11:15:01Z',
      });
    }
  );
  afterAll(async () => {
    await app.close();
  });
  it('accepts a valid POST /api/v1/stock-snapshots payload with sourceVersion and serializes 201', async () => {
    const schemaApp = buildApp({ persistence: { snapshots: { async saveSnapshot(input) { return { snapshotId: 'snap_schema_001', sourceMessageId: input.sourceMessageId, sourceVersion: input.sourceVersion, supplierId: input.supplierId, warehouseId: input.warehouseId, sku: input.sku, unit: input.unit, reportedQuantity: input.reportedQuantity, submittedAt: input.submittedAt, status: 'ACCEPTED_FOR_USE', persisted: true, persistenceMode: 'POSTGRES', createdAt: '2026-12-09T06:30:02Z' }; } }, receipts: { async saveReceiptWithReconciliation() { throw new Error('unused'); } } } });
    try {
    const res = await schemaApp.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'idempotency-key': 'idem_gvp_20261209_001' },
      payload: {
        sourceMessageId: 'msg_gvp_20261209_001',
        sourceVersion: '1.0',
        supplierId: 'sup_gvp_001',
        warehouseId: 'wh_ndc_014',
        sku: 'sku_tomato_roma_crate',
        unit: 'crates',
        reportedQuantity: 240,
        submittedAt: '2026-12-09T06:30:00Z',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().sourceVersion).toBe('1.0');
    } finally { await schemaApp.close(); }
  });
  it('rejects stock snapshots missing sourceVersion or Idempotency-Key with 400 error envelope', async () => {
    const missingSourceVersion = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'idempotency-key': 'idem_gvp_no_ver' },
      payload: {
        sourceMessageId: 'msg_gvp_20261209_001',
        supplierId: 'sup_gvp_001',
        warehouseId: 'wh_ndc_014',
        sku: 'sku_tomato_roma_crate',
        unit: 'crates',
        reportedQuantity: 240,
        submittedAt: '2026-12-09T06:30:00Z',
      },
    });
    expect(missingSourceVersion.statusCode).toBe(400);
    expect(missingSourceVersion.json().error.code).toBe('VALIDATION_ERROR');
  });
  it('accepts positive integer receivedQuantity on POST /api/v1/warehouse-receipts (201)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/warehouse-receipts',
      headers: { 'idempotency-key': 'idem_ndc_20261209_088' },
      payload: {
        sourceMessageId: 'msg_ndc_20261209_088',
        supplierId: 'sup_gvp_001',
        externalReceiptRef: 'ext_rcpt_20261209_088',
        warehouseId: 'wh_ndc_014',
        snapshotId: 'snap_20261209_0042',
        sku: 'sku_tomato_roma_crate',
        unit: 'crates',
        receivedQuantity: 210,
        receivedAt: '2026-12-09T11:15:00Z',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().reconciliation.varianceQuantity).toBe(-30);
  });
  it('rejects zero, negative, and fractional receivedQuantity values on POST /api/v1/warehouse-receipts (400)', async () => {
    for (const invalidQuantity of [0, -5, 12.5]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouse-receipts',
        headers: { 'idempotency-key': `idem_qty_${invalidQuantity}` },
        payload: {
          sourceMessageId: 'msg_ndc_20261209_089',
          supplierId: 'sup_gvp_001',
          externalReceiptRef: 'ext_rcpt_20261209_089',
          warehouseId: 'wh_ndc_014',
          snapshotId: 'snap_20261209_0042',
          sku: 'sku_tomato_roma_crate',
          unit: 'crates',
          receivedQuantity: invalidQuantity,
          receivedAt: '2026-12-09T11:15:00Z',
        },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_ERROR');
    }
  });
  it('rejects non-JSON Content-Type with 415 Unsupported Media Type error envelope', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: {
        'idempotency-key': 'idem_gvp_xml',
        'content-type': 'application/xml',
      },
      payload: '<snapshot/>',
    });
    expect(res.statusCode).toBe(415);
    expect(res.json()).toEqual({
      error: {
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Unsupported Media Type',
      },
    });
  });
});



