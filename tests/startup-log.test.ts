import { describe, it, expect } from 'vitest';
import { ConfigError, loadDatabaseConfig } from '../src/config/database.js';
import { resolveStartupContext, validationFailureRecord } from '../src/startup-log.js';
function captureError(env: NodeJS.ProcessEnv): ConfigError {
  try {
    loadDatabaseConfig(env);
  } catch (e) {
    return e as ConfigError;
  }
  throw new Error('expected loadDatabaseConfig to throw');
}
describe('resolveStartupContext', () => {
  it('defaults to development on port 3000', () => {
    expect(resolveStartupContext({})).toEqual({ environment: 'development', port: 3000 });
  });
  it('uses NODE_ENV and PORT when set', () => {
    expect(resolveStartupContext({ NODE_ENV: 'production', PORT: '8080' })).toEqual({
      environment: 'production',
      port: 8080,
    });
  });
  it('falls back to 3000 for an invalid PORT', () => {
    expect(resolveStartupContext({ PORT: 'abc' }).port).toBe(3000);
  });
});
describe('validationFailureRecord', () => {
  const context = { environment: 'test', port: 3000 };
  it('names the missing setting as a separate field', () => {
    const record = validationFailureRecord(context, captureError({}));
    expect(record).toMatchObject({
      environment: 'test',
      port: 3000,
      databaseConfig: 'invalid',
      setting: 'DATABASE_URL',
    });
  });
  it('never contains the password from a bad URL', () => {
    const error = captureError({ DATABASE_URL: 'mysql://u:secret-pass@localhost/db' });
    const record = validationFailureRecord(context, error);
    expect(JSON.stringify(record)).not.toContain('secret-pass');
  });
});