import { describe, it, expect, afterAll } from 'vitest';
import { buildApp } from '../src/app.js';
describe('Health Check Endpoint', () => {
  const app = buildApp();
  afterAll(async () => {
    await app.close();
  });
  it('GET /health returns 200 and the expected JSON contract', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.json()).toEqual({
      status: 'ok',
      service: 'harvestledger-exchange-api',
    });
  });
});