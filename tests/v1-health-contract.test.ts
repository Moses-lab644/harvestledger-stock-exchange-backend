import { describe, it, expect, afterAll } from 'vitest';
import { Writable } from 'node:stream';
import Fastify from 'fastify';
import { registerCentralErrorHandling } from '../src/errors/http-error-handler.js';
import { buildApp } from '../src/app.js';
import { v1StatusRoutes } from '../src/routes/v1/status.js';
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
  const app = buildApp({ config: { port: 3000, host: '0.0.0.0' }, logger: { stream: logStream } });
  afterAll(async () => {
    await app.close();
  });
  it('GET /api/v1/health generates a correlation requestId and reports honest HTTP-only readiness', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(res.statusCode).toBe(200);
    const headerRequestId = res.headers['x-request-id'];
    expect(typeof headerRequestId).toBe('string');
    const body = res.json();
    expect(body).toMatchObject({
      status: 'ok',
      service: 'harvestledger-exchange-api',
      apiVersion: 'v1',
      requestId: headerRequestId,
      liveness: { status: 'alive' },
      readiness: { status: 'http_ready_only', httpReady: true, databaseChecked: false },
    });
    expect(body.readiness.reason).toContain('PostgreSQL readiness probe is not implemented yet');
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
  });
  it('propagates a valid caller-supplied x-request-id across response headers, body, and structured logs', async () => {
    const customId = 'corr-ops-trace-20261210-42';
    const res = await app.inject({ method: 'GET', url: '/api/v1/health', headers: { 'x-request-id': customId } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-request-id']).toBe(customId);
    expect(res.json().requestId).toBe(customId);
    expect(logs.find((e) => e.requestId === customId && e.msg === 'HTTP request completed')).toMatchObject({
      requestId: customId,
      method: 'GET',
      route: '/api/v1/health',
      statusCode: 200,
    });
  });
  it('rejects malformed or whitespace-containing x-request-id headers with 400 VALIDATION_ERROR', async () => {
    for (const badId of ['   ', 'trace 42', ' leading']) {
      const res = await app.inject({ method: 'GET', url: '/api/v1/health', headers: { 'x-request-id': badId } });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_ERROR');
    }
  });
  it('returns schema-validated 500 INTERNAL_SERVER_ERROR when an unexpected failure occurs on /api/v1/health', async () => {
    const failingApp = Fastify({ logger: false });
    registerCentralErrorHandling(failingApp);
    failingApp.register(v1StatusRoutes, {
      prefix: '/api/v1',
      checkReadiness: async () => { throw new Error('unexpected probe failure'); },
    });
    try {
      const res = await failingApp.inject({ method: 'GET', url: '/api/v1/health' });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: { code: 'INTERNAL_SERVER_ERROR', message: 'Internal Server Error' } });
    } finally { await failingApp.close(); }

    const customStatusApp = Fastify({ logger: false });
    registerCentralErrorHandling(customStatusApp);
    customStatusApp.register(v1StatusRoutes, {
      prefix: '/api/v1',
      checkReadiness: async () => { throw Object.assign(new Error('probe unavailable'), { statusCode: 503 }); },
    });
    try {
      const res = await customStatusApp.inject({ method: 'GET', url: '/api/v1/health' });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: { code: 'INTERNAL_SERVER_ERROR', message: 'Internal Server Error' } });
    } finally { await customStatusApp.close(); }
  });
  it('GET /api/v1 exposes versioned endpoint discovery metadata with correlation ID', async () => {
    const customId = 'corr-discovery-001';
    const res = await app.inject({ method: 'GET', url: '/api/v1', headers: { 'x-request-id': customId } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-request-id']).toBe(customId);
    expect(res.json()).toEqual({
      service: 'harvestledger-exchange-api',
      apiVersion: 'v1',
      requestId: customId,
      endpoints: { health: '/api/v1/health', stockSnapshots: '/api/v1/stock-snapshots', warehouseReceipts: '/api/v1/warehouse-receipts' },
    });
  });
});



