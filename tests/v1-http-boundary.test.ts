import { describe, it, expect, afterAll } from 'vitest';
import { buildApp } from '../src/app.js';
describe('HTTP Boundary, Fault Regression & Versioning Behaviour (/api/v1)', () => {
  const app = buildApp();
  const validSnapshotPayload = {
    sourceMessageId: 'msg_gvp_20261209_001',
    sourceVersion: '1.0',
    supplierId: 'sup_gvp_001',
    warehouseId: 'wh_ndc_014',
    sku: 'sku_tomato_roma_crate',
    unit: 'crates',
    reportedQuantity: 240,
    submittedAt: '2026-12-09T06:30:00Z',
  };
  const validReceiptPayload = {
    sourceMessageId: 'msg_ndc_20261209_088',
    supplierId: 'sup_gvp_001',
    externalReceiptRef: 'ext_rcpt_20261209_088',
    warehouseId: 'wh_ndc_014',
    snapshotId: 'snap_20261209_0042',
    sku: 'sku_tomato_roma_crate',
    unit: 'crates',
    receivedQuantity: 210,
    receivedAt: '2026-12-09T11:15:00Z',
  };
  afterAll(async () => {
    await app.close();
  });
  it('accepts valid synthetic POST /api/v1/stock-snapshots and returns complete placeholder shape', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'idempotency-key': 'idem_gvp_20261209_001' },
      payload: validSnapshotPayload,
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
  it('accepts valid synthetic POST /api/v1/warehouse-receipts and returns complete receipt + reconciliation shape', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/warehouse-receipts',
      headers: { 'idempotency-key': 'idem_ndc_20261209_088' },
      payload: validReceiptPayload,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({
      receiptId: 'rcpt_placeholder_ext_rcpt_20261209_088',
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
        reconciliationId: 'rec_placeholder_ext_rcpt_20261209_088',
        reportedQuantity: 210,
        receivedQuantity: 210,
        varianceQuantity: 0,
        status: 'MATCHED',
      },
      persisted: false,
      persistenceMode: 'CONTRACT_PLACEHOLDER',
      createdAt: '2026-12-09T11:15:01Z',
    });
  });
  it('independently rejects stock snapshots missing a required field or with an invalid quantity (400)', async () => {
    const { sourceVersion: _omitted, ...missingRequiredField } =
      validSnapshotPayload;
    const missingFieldRes = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'idempotency-key': 'idem_snap_missing_field' },
      payload: missingRequiredField,
    });
    expect(missingFieldRes.statusCode).toBe(400);
    expect(missingFieldRes.json().error.code).toBe('VALIDATION_ERROR');
    const invalidQuantityRes = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'idempotency-key': 'idem_snap_invalid_qty' },
      payload: {
        ...validSnapshotPayload,
        reportedQuantity: -1,
      },
    });
    expect(invalidQuantityRes.statusCode).toBe(400);
    expect(invalidQuantityRes.json().error.code).toBe('VALIDATION_ERROR');
  });
  it('independently rejects warehouse receipts missing a required field or with an invalid quantity (400)', async () => {
    const { externalReceiptRef: _omitted, ...missingRequiredField } =
      validReceiptPayload;
    const missingFieldRes = await app.inject({
      method: 'POST',
      url: '/api/v1/warehouse-receipts',
      headers: { 'idempotency-key': 'idem_rcpt_missing_field' },
      payload: missingRequiredField,
    });
    expect(missingFieldRes.statusCode).toBe(400);
    expect(missingFieldRes.json().error.code).toBe('VALIDATION_ERROR');
    for (const invalidQty of [0, -3, 2.5]) {
      const invalidQuantityRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouse-receipts',
        headers: { 'idempotency-key': `idem_rcpt_invalid_qty_${invalidQty}` },
        payload: {
          ...validReceiptPayload,
          receivedQuantity: invalidQty,
        },
      });
      expect(invalidQuantityRes.statusCode).toBe(400);
      expect(invalidQuantityRes.json().error.code).toBe('VALIDATION_ERROR');
    }
  });
  it('rejects both text/plain and application/xml on both /api/v1 endpoints with 415 UNSUPPORTED_MEDIA_TYPE', async () => {
    const endpoints = ['/api/v1/stock-snapshots', '/api/v1/warehouse-receipts'];
    const unsupportedCases = [
      { contentType: 'text/plain', payload: 'plain text payload' },
      { contentType: 'application/xml', payload: '<payload/>' },
    ];
    for (const url of endpoints) {
      for (const { contentType, payload } of unsupportedCases) {
        const res = await app.inject({
          method: 'POST',
          url,
          headers: {
            'idempotency-key': 'idem_unsupported_media',
            'content-type': contentType,
          },
          payload,
        });
        expect(res.statusCode).toBe(415);
        expect(res.json()).toEqual({
          error: {
            code: 'UNSUPPORTED_MEDIA_TYPE',
            message: 'Unsupported Media Type: expected application/json',
          },
        });
      }
    }
  });
  it('rejects unknown body properties and numeric-string quantities on both /api/v1 endpoints (400 VALIDATION_ERROR)', async () => {
    // 1. Stock snapshot with unexpected property
    const snapshotExtraProp = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'idempotency-key': 'idem_snap_extra_prop' },
      payload: {
        ...validSnapshotPayload,
        unexpectedField: 'should-be-rejected',
      },
    });
    expect(snapshotExtraProp.statusCode).toBe(400);
    expect(snapshotExtraProp.json().error.code).toBe('VALIDATION_ERROR');
    // 2. Stock snapshot with numeric string quantity
    const snapshotStringQty = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'idempotency-key': 'idem_snap_string_qty' },
      payload: {
        ...validSnapshotPayload,
        reportedQuantity: '240',
      },
    });
    expect(snapshotStringQty.statusCode).toBe(400);
    expect(snapshotStringQty.json().error.code).toBe('VALIDATION_ERROR');
    // 3. Warehouse receipt with unexpected property
    const receiptExtraProp = await app.inject({
      method: 'POST',
      url: '/api/v1/warehouse-receipts',
      headers: { 'idempotency-key': 'idem_rcpt_extra_prop' },
      payload: {
        ...validReceiptPayload,
        extraMetadata: true,
      },
    });
    expect(receiptExtraProp.statusCode).toBe(400);
    expect(receiptExtraProp.json().error.code).toBe('VALIDATION_ERROR');
    // 4. Warehouse receipt with numeric string quantity
    const receiptStringQty = await app.inject({
      method: 'POST',
      url: '/api/v1/warehouse-receipts',
      headers: { 'idempotency-key': 'idem_rcpt_string_qty' },
      payload: {
        ...validReceiptPayload,
        receivedQuantity: '210',
      },
    });
    expect(receiptStringQty.statusCode).toBe(400);
    expect(receiptStringQty.json().error.code).toBe('VALIDATION_ERROR');
  });
  it('regression: blocks unversioned /stock-snapshots route and reserves /api/v2 for future incompatible changes', async () => {
    const unversioned = await app.inject({
      method: 'POST',
      url: '/stock-snapshots',
      headers: { 'idempotency-key': 'idem_unversioned' },
      payload: validSnapshotPayload,
    });
    expect(unversioned.statusCode).toBe(404);
    const reservedV2 = await app.inject({
      method: 'POST',
      url: '/api/v2/stock-snapshots',
      headers: { 'idempotency-key': 'idem_v2_future' },
      payload: validSnapshotPayload,
    });
    expect(reservedV2.statusCode).toBe(404);
    expect(reservedV2.json()).toEqual({
      error: 'not_found',
      message: 'Route not found',
    });
  });
});

