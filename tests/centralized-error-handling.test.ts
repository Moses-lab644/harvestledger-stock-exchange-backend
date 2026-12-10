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
        url: '/api/v1/non-existent-endpoint?secretToken=leak_me_not',
        headers: { 'x-request-id': 'corr-err-404' },
      });
      expect(notFoundRes.statusCode).toBe(404);
      expect(notFoundRes.headers['x-request-id']).toBe('corr-err-404');
      expect(notFoundRes.json()).toEqual({ error: 'not_found', message: 'Route not found' });
      expect(logs.find((l) => l.requestId === 'corr-err-404' && l.errorCode === 'NOT_FOUND')).toMatchObject({
        requestId: 'corr-err-404',
        route: '(unmatched)',
        statusCode: 404,
      });
      expect(JSON.stringify(logs)).not.toContain('leak_me_not');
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
  it('treats unexpected faults (including untrusted statusCode 400 or validation-like properties) as 500 without leaking markers to clients or logs', async () => {
    const { app, logs } = createCapturingApp();
    app.get('/test/unexpected-crash', async () => {
      throw new Error('pg pool exploded on postgresql://admin:ultra_secret_pw@10.0.1.99:5432/prod_db at socket.connect');
    });
    app.get('/test/untrusted-validation-like', async () => {
      throw Object.assign(new Error('INTERNAL_MARKER_TOKEN=secret_xyz_999'), {
        statusCode: 400,
        validation: [{ message: 'spoofed validation detail' }],
      });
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
      const errLog = logs.find((l) => l.requestId === 'corr-crash-500' && l.errorCode === 'INTERNAL_SERVER_ERROR');
      expect(errLog).toMatchObject({
        requestId: 'corr-crash-500',
        statusCode: 500,
        errorCode: 'INTERNAL_SERVER_ERROR',
        errorType: 'Error',
        diagnosticDetail: 'Unhandled runtime exception',
      });
      expect(JSON.stringify(errLog)).not.toContain('ultra_secret_pw');
      const spoofedRes = await app.inject({
        method: 'GET',
        url: '/test/untrusted-validation-like',
        headers: { 'x-request-id': 'corr-untrusted-400' },
      });
      expect(spoofedRes.statusCode).toBe(500);
      expect(spoofedRes.headers['x-request-id']).toBe('corr-untrusted-400');
      expect(spoofedRes.json()).toEqual({ error: { code: 'INTERNAL_SERVER_ERROR', message: 'Internal Server Error' } });
      expect(spoofedRes.body).not.toContain('INTERNAL_MARKER_TOKEN');
      expect(spoofedRes.body).not.toContain('secret_xyz_999');
      expect(spoofedRes.body).not.toContain('spoofed validation detail');
      const spoofedLog = logs.find((l) => l.requestId === 'corr-untrusted-400' && l.errorCode === 'INTERNAL_SERVER_ERROR');
      expect(spoofedLog).toMatchObject({
        requestId: 'corr-untrusted-400',
        statusCode: 500,
        errorCode: 'INTERNAL_SERVER_ERROR',
        diagnosticDetail: 'Unhandled runtime exception',
      });
      expect(JSON.stringify(spoofedLog)).not.toContain('INTERNAL_MARKER_TOKEN');
      expect(JSON.stringify(spoofedLog)).not.toContain('secret_xyz_999');
    } finally {
      await app.close();
    }
  });
  it('maps empty JSON body (400) and body-limit rejection (413) to safe client contracts with matching x-request-id logs', async () => {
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
    const app = buildApp({ logger: { stream }, bodyLimit: 64 });
    try {
      const emptyRes = await app.inject({
        method: 'POST',
        url: '/api/v1/stock-snapshots',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'idem-empty-json',
          'x-request-id': 'corr-empty-json-400',
        },
        payload: '',
      });
      expect(emptyRes.statusCode).toBe(400);
      expect(emptyRes.headers['x-request-id']).toBe('corr-empty-json-400');
      expect(emptyRes.json()).toEqual({
        error: { code: 'VALIDATION_ERROR', message: 'Empty JSON request body' },
      });
      expect(logs.find((l) => l.requestId === 'corr-empty-json-400' && l.errorCode === 'VALIDATION_ERROR')).toMatchObject({
        requestId: 'corr-empty-json-400',
        statusCode: 400,
        errorCode: 'VALIDATION_ERROR',
      });
      const oversizedPayload = JSON.stringify({ secretPayload: 'x'.repeat(200) });
      const largeRes = await app.inject({
        method: 'POST',
        url: '/api/v1/stock-snapshots',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'idem-too-large',
          'x-request-id': 'corr-body-limit-413',
        },
        payload: oversizedPayload,
      });
      expect(largeRes.statusCode).toBe(413);
      expect(largeRes.headers['x-request-id']).toBe('corr-body-limit-413');
      expect(largeRes.json()).toEqual({
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds maximum allowed size' },
      });
      expect(largeRes.body).not.toContain('secretPayload');
      expect(logs.find((l) => l.requestId === 'corr-body-limit-413' && l.errorCode === 'PAYLOAD_TOO_LARGE')).toMatchObject({
        requestId: 'corr-body-limit-413',
        statusCode: 413,
        errorCode: 'PAYLOAD_TOO_LARGE',
      });
    } finally {
      await app.close();
    }
  });
});