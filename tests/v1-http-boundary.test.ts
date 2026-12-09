import { describe, it, expect, afterAll } from 'vitest';
import { buildApp } from '../src/app.js';
describe('HTTP Boundary, Fault Regression & Versioning Behaviour (/api/v1)', () => {
  const app = buildApp();
  afterAll(async () => {
    await app.close();
  });
  it('accepts valid synthetic POST /api/v1/stock-snapshots and labels non-persisted placeholder boundary', async () => {
    const res = await app.inject({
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
    expect(res.json()).toEqual({
      snapshotId: 'snap_placeholder_msg_gvp_20261209_001',
      sourceMessageId: 'msg_gvp_20261209_001',
      sourceVersion: '1.0',
      supplierId: 'sup_gvp_001',
      warehouseId: 'wh_ndc_014',
      sku: 'sku_tomato_roma_crate',
      unit: 'crates',
      reportedQuantity: 240,
      submittedAt: '2026-12-09T06:30:00Z',
      status: 'PENDING_RECEIPT',
      persisted: false,
      persistenceMode: 'CONTRACT_PLACEHOLDER',
      createdAt: '2026-12-09T06:30:02Z',
    });
  });
  it('accepts valid synthetic POST /api/v1/warehouse-receipts and labels non-persisted placeholder boundary', async () => {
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
    const body = res.json();
    expect(body.receiptId).toBe('rcpt_placeholder_ext_rcpt_20261209_088');
    expect(body.receivedQuantity).toBe(210);
    expect(body.persisted).toBe(false);
    expect(body.persistenceMode).toBe('CONTRACT_PLACEHOLDER');
  });
  it('rejects malformed payloads and missing headers on /api/v1 routes with 400 VALIDATION_ERROR', async () => {
    const malformed = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'idempotency-key': 'idem_malformed' },
      payload: {
        sourceMessageId: 'msg_bad_01',
        // missing sourceVersion and invalid negative reportedQuantity
        supplierId: 'sup_gvp_001',
        warehouseId: 'wh_ndc_014',
        sku: 'sku_tomato_roma_crate',
        unit: 'crates',
        reportedQuantity: -10,
        submittedAt: 'not-a-timestamp',
      },
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error.code).toBe('VALIDATION_ERROR');
  });
  it('rejects unsupported content types on /api/v1 routes with 415 UNSUPPORTED_MEDIA_TYPE', async () => {
    const unsupported = await app.inject({
      method: 'POST',
      url: '/api/v1/warehouse-receipts',
      headers: {
        'idempotency-key': 'idem_xml_01',
        'content-type': 'application/xml',
      },
      payload: '<receipt/>',
    });
    expect(unsupported.statusCode).toBe(415);
    expect(unsupported.json()).toEqual({
      error: {
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Unsupported Media Type',
      },
    });
  });
  it('regression: blocks unversioned /stock-snapshots route and zero-quantity warehouse receipts', async () => {
    const unversioned = await app.inject({
      method: 'POST',
      url: '/stock-snapshots',
      headers: { 'idempotency-key': 'idem_unversioned' },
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
    expect(unversioned.statusCode).toBe(404);
    const zeroReceipt = await app.inject({
      method: 'POST',
      url: '/api/v1/warehouse-receipts',
      headers: { 'idempotency-key': 'idem_zero_qty' },
      payload: {
        sourceMessageId: 'msg_ndc_20261209_088',
        supplierId: 'sup_gvp_001',
        externalReceiptRef: 'ext_rcpt_20261209_088',
        warehouseId: 'wh_ndc_014',
        snapshotId: 'snap_20261209_0042',
        sku: 'sku_tomato_roma_crate',
        unit: 'crates',
        receivedQuantity: 0,
        receivedAt: '2026-12-09T11:15:00Z',
      },
    });
    expect(zeroReceipt.statusCode).toBe(400);
    expect(zeroReceipt.json().error.code).toBe('VALIDATION_ERROR');
  });
  it('preserves /api/v1 reachability and documented shape while reserving /api/v2 for future incompatible changes', async () => {
    const v1Health = await app.inject({ method: 'GET', url: '/health' });
    expect(v1Health.statusCode).toBe(200);
    const reservedV2 = await app.inject({
      method: 'POST',
      url: '/api/v2/stock-snapshots',
      headers: { 'idempotency-key': 'idem_v2_future' },
      payload: {},
    });
    expect(reservedV2.statusCode).toBe(404);
    expect(reservedV2.json()).toEqual({
      error: 'not_found',
      message: 'Route not found',
    });
  });
});
