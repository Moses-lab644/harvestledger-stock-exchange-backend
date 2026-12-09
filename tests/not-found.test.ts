import { describe, it, expect, afterAll } from 'vitest';
import { buildApp } from '../src/app.js';
describe('Unknown route handling', () => {
  const app = buildApp();
  afterAll(async () => {
    await app.close();
  });
  const notFoundBody = { error: 'not_found', message: 'Route not found' };
  it('GET on an unknown route returns 404 with the JSON contract', async () => {
    const response = await app.inject({ method: 'GET', url: '/does-not-exist' });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.json()).toEqual(notFoundBody);
  });
  it('uses the same contract for an unsupported method on a known path', async () => {
    const response = await app.inject({ method: 'POST', url: '/health' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual(notFoundBody);
  });
  it('does not echo the requested path back to the client', async () => {
    const response = await app.inject({ method: 'GET', url: '/secret-token-123' });
    expect(response.body).not.toContain('secret-token-123');
  });
});