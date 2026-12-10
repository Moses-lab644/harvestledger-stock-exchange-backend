import { describe, it, expect } from 'vitest';
import { Writable } from 'node:stream';
import { buildApp } from '../src/app.js';
import { ConfigError } from '../src/config/database.js';
import {
  ConflictAppError,
  DependencyUnavailableAppError,
  UnprocessableDomainAppError,
} from '../src/errors/app-error.js';
function createCapturingApp() {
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
  return { app: buildApp({ logger: { stream } }), logs };
}
describe('Centralized Safe HTTP Error & Not-Found Handling', () => {
  it('handles predictable client failures (400 validation, 404 not found) with x-request-id and structured logs', async () => {
    const { app, logs } = createCapturingApp();
    try {
      const notFoundRes = await app.inject({
        method: 'GET',
        url: '/api/v1/non-existent-endpoint',
        headers: { 'x-request-id': 'corr-err-404' },
      });
      expect(notFoundRes.statusCode).toBe(404);
      expect(notFoundRes.headers['x-request-id']).toBe('corr-err-404');
      expect(notFoundRes.json()).toEqual({ error: 'not_found', message: 'Route not found' });
      expect(logs.find((l) => l.requestId === 'corr-err-404' && l.errorCode === 'NOT_FOUND')).toMatchObject({
        requestId: 'corr-err-404',
        statusCode: 404,
      });
      const validationRes = await app.inject({
        method: 'POST',
        url: '/api/v1/stock-snapshots',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'idem-err-400',
          'x-request-id': 'corr-err-400',
        },
        payload: { invalid: true },
      });
      expect(validationRes.statusCode).toBe(400);
      expect(validationRes.headers['x-request-id']).toBe('corr-err-400');
      expect(validationRes.json().error.code).toBe('VALIDATION_ERROR');
      expect(logs.find((l) => l.requestId === 'corr-err-400' && l.errorCode === 'VALIDATION_ERROR')).toMatchObject({
        requestId: 'corr-err-400',
        statusCode: 400,
      });
    } finally {
      await app.close();
    }
  });
  it('maps expected application errors (409, 422, 503 dependency unavailable, 500 config error) without leaking internals', async () => {
    const { app, logs } = createCapturingApp();
    app.get('/test/conflict', async () => { throw new ConflictAppError('Duplicate sourceMessageId'); });
    app.get('/test/unprocessable', async () => { throw new UnprocessableDomainAppError('Supplier is not authorized for SKU'); });
    app.get('/test/unavailable', async () => {
      throw new DependencyUnavailableAppError('Connection refused to postgresql://harvest_user:topsecret99@db.internal:5432/harvestledger');
    });
    app.get('/test/config-error', async () => { throw new ConfigError('Invalid DATABASE_URL secret', 'DATABASE_URL'); });
    try {
      const conflictRes = await app.inject({ method: 'GET', url: '/test/conflict' });
      expect(conflictRes.statusCode).toBe(409);
      expect(conflictRes.json()).toEqual({ error: { code: 'CONFLICT', message: 'Duplicate sourceMessageId' } });
      const unprocRes = await app.inject({ method: 'GET', url: '/test/unprocessable' });
      expect(unprocRes.statusCode).toBe(422);
      expect(unprocRes.json()).toEqual({ error: { code: 'UNPROCESSABLE_ENTITY', message: 'Supplier is not authorized for SKU' } });
      const unavailRes = await app.inject({
        method: 'GET',
        url: '/test/unavailable',
        headers: { 'x-request-id': 'corr-err-503' },
      });
      expect(unavailRes.statusCode).toBe(503);
      expect(unavailRes.headers['x-request-id']).toBe('corr-err-503');
      expect(unavailRes.json()).toEqual({ error: { code: 'DEPENDENCY_UNAVAILABLE', message: 'Service dependency unavailable' } });
      expect(unavailRes.body).not.toContain('topsecret99');
      expect(unavailRes.body).not.toContain('db.internal');
      const unavailLog = logs.find((l) => l.requestId === 'corr-err-503' && l.errorCode === 'DEPENDENCY_UNAVAILABLE');
      expect(unavailLog?.diagnosticDetail).toContain('<redacted>:<redacted>@db.internal');
      expect(JSON.stringify(unavailLog)).not.toContain('topsecret99');
      const cfgRes = await app.inject({ method: 'GET', url: '/test/config-error' });
      expect(cfgRes.statusCode).toBe(500);
      expect(cfgRes.json()).toEqual({ error: { code: 'CONFIGURATION_ERROR', message: 'Service configuration error' } });
    } finally {
      await app.close();
    }
  });
  it('catches unexpected thrown faults, hides stack traces and secrets from clients, and logs correlated diagnostics', async () => {
    const { app, logs } = createCapturingApp();
    app.get('/test/unexpected-crash', async () => {
      throw new Error('pg pool exploded on postgresql://admin:ultra_secret_pw@10.0.1.99:5432/prod_db at socket.connect');
    });
    app.get('/test/untrusted-400', async () => {
      throw Object.assign(new Error('INTERNAL_MARKER_TOKEN=secret_xyz_999'), { statusCode: 400 });
    });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/test/unexpected-crash',
        headers: { 'x-request-id': 'corr-crash-500' },
      });
      expect(res.statusCode).toBe(500);
      expect(res.headers['x-request-id']).toBe('corr-crash-500');
      expect(res.json()).toEqual({ error: { code: 'INTERNAL_SERVER_ERROR', message: 'Internal Server Error' } });
      expect(res.body).not.toContain('ultra_secret_pw');
      expect(res.body).not.toContain('10.0.1.99');
      expect(res.body).not.toContain('pg pool exploded');
      const errLog = logs.find((l) => l.requestId === 'corr-crash-500' && l.errorCode === 'INTERNAL_SERVER_ERROR');
      expect(errLog).toBeDefined();
      expect(errLog?.diagnosticDetail).toContain('<redacted>:<redacted>@10.0.1.99:5432/prod_db');
      expect(typeof errLog?.stack).toBe('string');
      expect(JSON.stringify(errLog)).not.toContain('ultra_secret_pw');

      const untrusted400Res = await app.inject({
        method: 'GET',
        url: '/test/untrusted-400',
        headers: { 'x-request-id': 'corr-untrusted-400' },
      });
      expect(untrusted400Res.statusCode).toBe(500);
      expect(untrusted400Res.headers['x-request-id']).toBe('corr-untrusted-400');
      expect(untrusted400Res.json()).toEqual({ error: { code: 'INTERNAL_SERVER_ERROR', message: 'Internal Server Error' } });
      expect(untrusted400Res.body).not.toContain('INTERNAL_MARKER_TOKEN');
      expect(untrusted400Res.body).not.toContain('secret_xyz_999');
      expect(logs.find((l) => l.requestId === 'corr-untrusted-400' && l.errorCode === 'INTERNAL_SERVER_ERROR')).toMatchObject({
        requestId: 'corr-untrusted-400',
        statusCode: 500,
      });
    } finally {
      await app.close();
    }
  });
});

