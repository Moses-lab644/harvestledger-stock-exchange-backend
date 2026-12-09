import type { ConfigError } from './config/database.js';
/** Safe runtime facts reported at startup. Contains no connection details. */
export interface StartupContext {
  environment: string;
  port: number;
}
/** Resolves the environment name and the effective HTTP port (value or default). */
export function resolveStartupContext(env: NodeJS.ProcessEnv = process.env): StartupContext {
  return {
    environment: env.NODE_ENV?.trim() || 'development',
    port: Number(env.PORT) || 3000,
  };
}
/**
 * Structured record for a failed startup validation. Fields are named so
 * operators and tools can read them directly. It carries the name of the
 * offending setting and the safe error text, never the database URL or password.
 */
export function validationFailureRecord(context: StartupContext, error: ConfigError) {
  return {
    level: 50,
    time: Date.now(),
    msg: 'Startup aborted: invalid configuration',
    environment: context.environment,
    port: context.port,
    databaseConfig: 'invalid',
    setting: error.setting,
    reason: error.message,
  };
}