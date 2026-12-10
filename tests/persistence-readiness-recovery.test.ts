import { describe, it, expect } from 'vitest';
import { Writable } from 'node:stream';
import { buildApp } from '../src/app.js';
import { SimulatedPersistenceReadinessProbe } from '../src/persistence/readiness.js';
describe('Persistence Readiness Boundary, Failure Diagnosis & Recovery', () => {
  it('distinguishes alive-but-not-ready (503) during persistence outage and recovers to 200 without route code changes', async () => {
    const logs: Array<Record<string, unknown>> = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
          if (line.trim()) {
            logs.push(JSON.parse(line) as Record<string, unknown>);
          }
        }
        callback();
      },
    });
    const probe = new SimulatedPersistenceReadinessProbe();
    const app = buildApp({
      logger: { stream },
      readinessProbe: probe,
    });
    try {
      // 1. Initial healthy baseline
      const initialRes = await app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { 'x-request-id': 'corr-ready-initial-200' },
      });
      expect(initialRes.statusCode).toBe(200);
      expect(initialRes.json()).toMatchObject({
        status: 'ok',
        liveness: { status: 'alive' },
        readiness: {
          status: 'http_ready_only',
          httpReady: true,
          databaseChecked: false,
        },
      });
      // 2. Simulate persistence failure via dependency injection
      probe.setUnreachable(
        'Connection refused to postgresql://harvest_user:secret_pass@db.internal:5432/harvestledger',
      );
      const failedRes = await app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { 'x-request-id': 'corr-ready-down-503' },
      });
      expect(failedRes.statusCode).toBe(503);
      expect(failedRes.headers['x-request-id']).toBe('corr-ready-down-503');
      expect(failedRes.json()).toMatchObject({
        status: 'not_ready',
        service: 'harvestledger-exchange-api',
        apiVersion: 'v1',
        requestId: 'corr-ready-down-503',
        liveness: { status: 'alive' },
        readiness: {
          status: 'not_ready',
          httpReady: true,
          databaseChecked: true,
          reason: 'Persistence dependency is currently unreachable',
        },
      });
      expect(failedRes.body).not.toContain('secret_pass');
      expect(failedRes.body).not.toContain('db.internal');
      const failureLog = logs.find(
        (entry) =>
          entry.requestId === 'corr-ready-down-503' &&
          entry.readinessStatus === 'not_ready',
      );
      expect(failureLog).toMatchObject({
        requestId: 'corr-ready-down-503',
        method: 'GET',
        route: '/api/v1/health',
        statusCode: 503,
        livenessStatus: 'alive',
        readinessStatus: 'not_ready',
      });
      expect(failureLog?.diagnosticDetail).toContain('<redacted>:<redacted>@db.internal');
      expect(JSON.stringify(failureLog)).not.toContain('secret_pass');
      // 3. Restore healthy persistence dependency without changing route code
      probe.setReachable();
      const recoveredRes = await app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { 'x-request-id': 'corr-ready-recovered-200' },
      });
      expect(recoveredRes.statusCode).toBe(200);
      expect(recoveredRes.headers['x-request-id']).toBe('corr-ready-recovered-200');
      expect(recoveredRes.json()).toMatchObject({
        status: 'ok',
        requestId: 'corr-ready-recovered-200',
        liveness: { status: 'alive' },
        readiness: {
          status: 'http_ready_only',
          httpReady: true,
          databaseChecked: false,
        },
      });
    } finally {
      await app.close();
    }
  });
});