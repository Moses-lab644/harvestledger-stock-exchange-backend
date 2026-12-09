import { describe, it, expect } from 'vitest';
import { loadEnvFileIfPresent } from '../src/env-file.js';
const errnoError = (code: string) => Object.assign(new Error('secret file details'), { code });
describe('loadEnvFileIfPresent', () => {
  it('returns null when the file loads', () => {
    expect(loadEnvFileIfPresent(() => {}, 'v22.0.0')).toBeNull();
  });
  it('treats a missing .env file as fine', () => {
    expect(
      loadEnvFileIfPresent(() => {
        throw errnoError('ENOENT');
      }, 'v22.0.0'),
    ).toBeNull();
  });
  it('reports an unsupported Node.js version instead of ignoring the file', () => {
    const failure = loadEnvFileIfPresent(null, 'v20.5.0');
    expect(failure).toMatchObject({
      level: 50,
      nodeVersion: 'v20.5.0',
      required: '>=20.12',
    });
    expect(failure?.msg).toContain('unsupported Node.js version');
  });
  it('reports an unreadable .env with only the error code', () => {
    const failure = loadEnvFileIfPresent(() => {
      throw errnoError('EACCES');
    }, 'v22.0.0');
    expect(failure).toMatchObject({ level: 50, code: 'EACCES' });
    expect(JSON.stringify(failure)).not.toContain('secret file details');
  });
});