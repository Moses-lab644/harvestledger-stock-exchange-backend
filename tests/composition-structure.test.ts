import { describe, it, expect, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { buildApp } from '../src/app.js';
import { loadAppConfig } from '../src/config/app-config.js';
import { ConfigError } from '../src/config/database.js';
import { ExchangePersistenceBoundary } from '../src/persistence/exchange-repository.js';
import { ExchangeApplicationService } from '../src/services/exchange-service.js';
describe('Fastify Composition Structure & Layer Separation', () => {
  it('accepts unset and valid integer ports while rejecting malformed, fractional, negative, and out-of-range ports', () => {
    expect(loadAppConfig({})).toEqual({
      environment: 'development',
      host: '0.0.0.0',
      port: 3000,
    });
    const valid = loadAppConfig(
      {
        NODE_ENV: 'production',
        PORT: '8080',
        HOST: '127.0.0.1',
        DATABASE_URL: 'postgresql://app_user:secret@db.internal:5432/harvestledger',
      },
      { requireDatabase: true },
    );
    expect(valid).toMatchObject({
      environment: 'production',
      host: '127.0.0.1',
      port: 8080,
      database: {
        host: 'db.internal',
        port: 5432,
        database: 'harvestledger',
        user: 'app_user',
      },
    });
    for (const invalidPort of ['abc', '3000px', '3000.5', '-1', '-8080', '0', '65536', '99999']) {
      try {
        loadAppConfig({ PORT: invalidPort });
        throw new Error(`Expected PORT=${invalidPort} to fail validation`);
      } catch (err) {
        expect(err).toBeInstanceOf(ConfigError);
        expect((err as ConfigError).setting).toBe('PORT');
      }
    }
  });
  it('aborts server startup before opening a listener when PORT is invalid', () => {
    const tsxBin = resolve(process.cwd(), 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
    const result = spawnSync(tsxBin, ['src/server.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: '3000.5',
        HOST: '127.0.0.1',
        DATABASE_URL: 'postgresql://harvest_dev:secret@localhost:5432/harvestledger_dev',
      },
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    const record = JSON.parse(result.stderr.trim()) as {
      msg: string;
      setting: string;
      reason: string;
    };
    expect(record.msg).toBe('Startup aborted: invalid configuration');
    expect(record.setting).toBe('PORT');
    expect(record.reason).not.toContain('secret');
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
    const persistence: ExchangePersistenceBoundary = {
      snapshots: { saveSnapshot },
      receipts: { saveReceiptWithReconciliation: vi.fn() },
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
