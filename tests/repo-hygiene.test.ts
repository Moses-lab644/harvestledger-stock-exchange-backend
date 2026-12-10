import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadDatabaseConfig } from '../src/config/database.js';
describe('Repository Hygiene, Environment Template & Tooling Baseline', () => {
  const rootDir = process.cwd();
  it('commits root .gitignore rules excluding dependencies, build artifacts, secrets, coverage, logs, and OS/editor files', async () => {
    const gitignore = await readFile(resolve(rootDir, '.gitignore'), 'utf8');
    for (const rule of [
      'node_modules/',
      'dist/',
      '.env',
      '.env.*',
      '!.env.example',
      'coverage/',
      '*.log',
      '.vscode/',
      '.DS_Store',
    ]) {
      expect(gitignore).toContain(rule);
    }
  });
  it('provides a secret-free .env.example with PORT, HOST, and a valid placeholder DATABASE_URL', async () => {
    const envExample = await readFile(resolve(rootDir, '.env.example'), 'utf8');
    expect(envExample).toContain('PORT=3000');
    expect(envExample).toContain('HOST=0.0.0.0');
    const dbLine = envExample
      .split(/\r?\n/)
      .find((line) => line.startsWith('DATABASE_URL='));
    expect(dbLine).toBeDefined();
    const parsed = loadDatabaseConfig({ DATABASE_URL: dbLine!.slice('DATABASE_URL='.length) });
    expect(parsed).toMatchObject({
      host: 'localhost',
      port: 5432,
      database: 'harvestledger_dev',
      user: 'harvest_dev',
    });
  });
  it('configures runnable TypeScript, Fastify, PostgreSQL, and Vitest scripts in package.json', async () => {
    const pkg = JSON.parse((await readFile(resolve(rootDir, 'package.json'), 'utf8')).replace(/^\uFEFF/, '')) as {
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.scripts).toMatchObject({
      dev: 'tsx watch src/server.ts',
      build: 'tsc',
      start: 'node dist/server.js',
      test: 'vitest run',
    });
    expect(pkg.dependencies.fastify).toBeTruthy();
    expect(pkg.dependencies.pg).toBeTruthy();
    expect(pkg.devDependencies.typescript).toBeTruthy();
    expect(pkg.devDependencies.vitest).toBeTruthy();
  });
});

