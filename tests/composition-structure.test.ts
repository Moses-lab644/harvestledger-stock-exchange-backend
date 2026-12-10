import { describe, it, expect, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadAppConfig } from '../src/config/app-config.js';
import { ExchangePersistenceBoundary } from '../src/persistence/exchange-repository.js';
import { ExchangeApplicationService } from '../src/services/exchange-service.js';
describe('Fastify Composition Structure & Layer Separation', () => {
  it('loads HTTP and optional database configuration cleanly via loadAppConfig', () => {
    const httpOnly = loadAppConfig({ PORT: '4010', HOST: '127.0.0.1' });
    expect(httpOnly).toEqual({
      environment: 'development',
      host: '127.0.0.1',
      port: 4010,
    });
    const withDb = loadAppConfig(
      {
        NODE_ENV: 'production',
        PORT: '8080',
        HOST: '0.0.0.0',
        DATABASE_URL: 'postgresql://app_user:secret@db.internal:5432/harvestledger',
      },
      { requireDatabase: true },
    );
    expect(withDb.database).toMatchObject({
      host: 'db.internal',
      port: 5432,
      database: 'harvestledger',
      user: 'app_user',
    });
  });
  it('executes ExchangeApplicationService workflows directly against ExchangePersistenceBoundary without HTTP', async () => {
    const saveSnapshot = vi.fn().mockResolvedValue({
      snapshotId: 'snap_unit_001',
      sourceMessageId: 'msg_unit_001',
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
    const saveReceiptWithReconciliation = vi.fn();
    const persistence: ExchangePersistenceBoundary = {
      snapshots: { saveSnapshot },
      receipts: { saveReceiptWithReconciliation },
    };
    const service = new ExchangeApplicationService(persistence);
    const result = await service.recordStockSnapshot({
      idempotencyKey: 'idem-unit-001',
      sourceMessageId: 'msg_unit_001',
      sourceVersion: '1.0',
      supplierId: 'sup_gvp_001',
      warehouseId: 'wh_ndc_014',
      sku: 'sku_tomato_roma_crate',
      unit: 'crates',
      reportedQuantity: 240,
      submittedAt: '2026-12-09T06:30:00Z',
    });
    expect(saveSnapshot).toHaveBeenCalledTimes(1);
    expect(result.snapshotId).toBe('snap_unit_001');
  });
  it('wires injected persistence boundary through buildApp composition root', async () => {
    const saveReceiptWithReconciliation = vi.fn().mockResolvedValue({
      receiptId: 'rcpt_injected_001',
      sourceMessageId: 'msg_rcpt_001',
      supplierId: 'sup_gvp_001',
      externalReceiptRef: 'ext_001',
      warehouseId: 'wh_ndc_014',
      snapshotId: 'snap_001',
      sku: 'sku_tomato_roma_crate',
      unit: 'crates',
      receivedQuantity: 210,
      receivedAt: '2026-12-09T11:15:00Z',
      reconciliation: {
        reconciliationId: 'rec_injected_001',
        reportedQuantity: 210,
        receivedQuantity: 210,
        varianceQuantity: 0,
        status: 'MATCHED',
      },
      persisted: false,
      persistenceMode: 'CONTRACT_PLACEHOLDER',
      createdAt: '2026-12-09T11:15:01Z',
    });
    const app = buildApp({
      persistence: {
        snapshots: { saveSnapshot: vi.fn() },
        receipts: { saveReceiptWithReconciliation },
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/warehouse-receipts',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'idem-rcpt-001',
      },
      payload: {
        sourceMessageId: 'msg_rcpt_001',
        supplierId: 'sup_gvp_001',
        externalReceiptRef: 'ext_001',
        warehouseId: 'wh_ndc_014',
        snapshotId: 'snap_001',
        sku: 'sku_tomato_roma_crate',
        unit: 'crates',
        receivedQuantity: 210,
        receivedAt: '2026-12-09T11:15:00Z',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(saveReceiptWithReconciliation).toHaveBeenCalledTimes(1);
    expect(res.json().receiptId).toBe('rcpt_injected_001');
  });
});
