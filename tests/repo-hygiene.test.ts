import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ConfigError, loadDatabaseConfig } from '../src/config/database.js';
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
  it('provides a credential-free .env.example with PORT, HOST, and an empty DATABASE_URL placeholder', async () => {
    const envExample = await readFile(resolve(rootDir, '.env.example'), 'utf8');
    expect(envExample).toContain('PORT=3000');
    expect(envExample).toContain('HOST=0.0.0.0');
    expect(envExample).toMatch(/^DATABASE_URL=\s*$/m);
    expect(envExample).not.toMatch(/postgres(ql)?:\/\//i);
    expect(() => loadDatabaseConfig({ DATABASE_URL: '' })).toThrow(ConfigError);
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
  it('keeps example env files trackable: exceptions come after the patterns they except, and build/editor artifacts are ignored', async () => {
    const rules = (await readFile(resolve(rootDir, '.gitignore'), 'utf8'))
      .split(/\r?\n/)
      .map((line) => line.trim());
    const at = (rule: string) => rules.indexOf(rule);
    expect(at('.env.*')).toBeGreaterThan(-1);
    for (const keep of ['!.env.example', '!.env.sample', '!.env.template']) {
      expect(at(keep)).toBeGreaterThan(at('.env.*'));
    }
    for (const rule of ['build/', '.idea/', '*.tsbuildinfo', 'Thumbs.db']) {
      expect(rules).toContain(rule);
    }
  });
  const insideGit = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: rootDir }).status === 0;
  it.skipIf(!insideGit)('has the root .gitignore tracked by Git', () => {
    const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '.gitignore'], { cwd: rootDir });
    expect(tracked.status).toBe(0);
  });
});
