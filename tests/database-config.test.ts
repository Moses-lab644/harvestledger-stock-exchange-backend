import { describe, it, expect } from 'vitest';
import {
  ConfigError,
  describeDatabaseConfig,
  loadDatabaseConfig,
} from '../src/config/database.js';

const URL_OK = 'postgresql://harvest_dev:secret-pass@localhost:5433/harvestledger_dev';

describe('loadDatabaseConfig', () => {
  it('parses a valid DATABASE_URL', () => {
    expect(loadDatabaseConfig({ DATABASE_URL: URL_OK })).toEqual({
      connectionString: URL_OK,
      host: 'localhost',
      port: 5433,
      database: 'harvestledger_dev',
      user: 'harvest_dev',
    });
  });

  it('defaults the port to 5432', () => {
    const cfg = loadDatabaseConfig({ DATABASE_URL: 'postgresql://u:p@localhost/db' });
    expect(cfg.port).toBe(5432);
  });

  it('fails clearly when DATABASE_URL is missing or blank', () => {
    expect(() => loadDatabaseConfig({})).toThrow(ConfigError);
    expect(() => loadDatabaseConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadDatabaseConfig({ DATABASE_URL: '   ' })).toThrow(/DATABASE_URL/);
  });

  it('rejects malformed values and wrong schemes', () => {
    expect(() => loadDatabaseConfig({ DATABASE_URL: 'not a url' })).toThrow(ConfigError);
    expect(() =>
      loadDatabaseConfig({ DATABASE_URL: 'mysql://u:secret-pass@localhost/db' }),
    ).toThrow(/postgresql/);
  });

  it('rejects a URL without a database name', () => {
    expect(() =>
      loadDatabaseConfig({ DATABASE_URL: 'postgresql://u:p@localhost:5432/' }),
    ).toThrow(/database name/);
  });

  it('never leaks the password in errors or descriptions', () => {
    let message = '';
    try {
      loadDatabaseConfig({ DATABASE_URL: 'mysql://u:secret-pass@localhost/db' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toContain('secret-pass');
    expect(describeDatabaseConfig(loadDatabaseConfig({ DATABASE_URL: URL_OK }))).not.toContain(
      'secret-pass',
    );
  });

  it('reports malformed percent-encoding as a ConfigError without leaking the password', () => {
    let error: unknown;
    try {
      loadDatabaseConfig({ DATABASE_URL: 'postgresql://us%zzer:secret-pass@localhost/db' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toContain('DATABASE_URL');
    expect((error as Error).message).not.toContain('secret-pass');
  });

  it('rejects port 0 with a ConfigError that names DATABASE_URL and hides the password', () => {
    let error: unknown;
    try {
      loadDatabaseConfig({ DATABASE_URL: 'postgresql://u:secret-pass@localhost:0/db' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toContain('DATABASE_URL');
    expect((error as Error).message).not.toContain('secret-pass');
  });
});
