import { describe, it, expect, afterAll } from 'vitest';
import { Writable } from 'node:stream';
import { buildApp } from '../src/app.js';
describe('Versioned Health & Discovery API Contract (/api/v1)', () => {
  const logs: Array<Record<string, unknown>> = [];
  const logStream = new Writable({
    write(chunk, _encoding, callback) {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (line.trim()) {
          logs.push(JSON.parse(line) as Record<string, unknown>);
        }
      }
      callback();
    },
  });
  const app = buildApp({ logger: { stream: logStream } });
  afterAll(async () => {
    await app.close();
  });
  it('GET /api/v1/health generates a correlation requestId and reports honest HTTP-only readiness', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/health',
    });
    expect(res.statusCode).toBe(200);
    const headerRequestId = res.headers['x-request-id'];
    expect(typeof headerRequestId).toBe('string');
    expect((headerRequestId as string).length).toBeGreaterThan(0);
    const body = res.json();
    expect(body).toMatchObject({
      status: 'ok',
      service: 'harvestledger-exchange-api',
      apiVersion: 'v1',
      requestId: headerRequestId,
      liveness: { status: 'alive' },
      readiness: {
        status: 'http_ready_only',
        httpReady: true,
        databaseChecked: false,
      },
    });
    expect(body.readiness.reason).toContain('PostgreSQL readiness probe is not implemented yet');
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
  });
  it('propagates a valid caller-supplied x-request-id across response headers, body, and structured logs', async () => {
    const customId = 'corr-ops-trace-20261210-42';
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { 'x-request-id': customId },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-request-id']).toBe(customId);
    expect(res.json().requestId).toBe(customId);
    const matchingLog = logs.find(
      (entry) => entry.requestId === customId && entry.msg === 'HTTP request completed',
    );
    expect(matchingLog).toMatchObject({
      requestId: customId,
      method: 'GET',
      url: '/api/v1/health',
      statusCode: 200,
    });
  });
  it('rejects malformed x-request-id headers with 400 VALIDATION_ERROR and logs failure correlation', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { 'x-request-id': '   ' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
    expect(typeof res.headers['x-request-id']).toBe('string');
  });
  it('GET /api/v1 exposes versioned endpoint discovery metadata with correlation ID', async () => {
    const customId = 'corr-discovery-001';
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1',
      headers: { 'x-request-id': customId },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-request-id']).toBe(customId);
    expect(res.json()).toEqual({
      service: 'harvestledger-exchange-api',
      apiVersion: 'v1',
      requestId: customId,
      endpoints: {
        health: '/api/v1/health',
        stockSnapshots: '/api/v1/stock-snapshots',
        warehouseReceipts: '/api/v1/warehouse-receipts',
      },
    });
  });
});
