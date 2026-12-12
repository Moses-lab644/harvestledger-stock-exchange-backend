import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';
import { buildApp } from './app.js';
import { loadAppConfig } from './config/app-config.js';
import { ConfigError } from './config/database.js';
import { loadEnvFileIfPresent } from './env-file.js';
import { PostgresPoolLike } from './persistence/postgres-pool.js';
import { resolveStartupContext, validationFailureRecord } from './startup-log.js';
export type ShutdownSignal = 'SIGINT' | 'SIGTERM';
export interface SignalTarget {
  on(event: ShutdownSignal, listener: (signal: ShutdownSignal) => void): unknown;
  off(event: ShutdownSignal, listener: (signal: ShutdownSignal) => void): unknown;
}
export interface StartServerOptions {
  env?: NodeJS.ProcessEnv;
  loadEnvFile?: boolean;
  dbPool?: PostgresPoolLike;
  logger?: boolean;
  signalTarget?: SignalTarget;
  exit?: (code: number) => void;
}
export interface RunningServerHandle {
  shutdown: (signal?: ShutdownSignal) => Promise<void>;
}
/**
 * Process startup entry point: validates environment configuration, builds the
 * composed Fastify application, registers idempotent SIGINT/SIGTERM orderly
 * shutdown hooks that close the app and database pool, and starts listening.
 */
export const startServer = async (
  options: StartServerOptions = {},
): Promise<RunningServerHandle | undefined> => {
  const env = options.env ?? process.env;
  const shouldLoadEnv = options.loadEnvFile ?? options.env === undefined;
  const signalTarget: SignalTarget = options.signalTarget ?? (process as unknown as EventEmitter);
  const exit = options.exit ?? ((code: number) => process.exit(code));
  if (shouldLoadEnv) {
    const envFailure = loadEnvFileIfPresent();
    if (envFailure) {
      process.stderr.write(`${JSON.stringify(envFailure)}\n`);
      process.exitCode = 1;
      return undefined;
    }
  }
  const context = resolveStartupContext(env);
  let appConfig;
  try {
    appConfig = loadAppConfig(env, { requireDatabase: true });
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${JSON.stringify(validationFailureRecord(context, err))}\n`);
      process.exitCode = 1;
      return undefined;
    }
    throw err;
  }
  const app = buildApp({
    logger: options.logger ?? true,
    config: appConfig,
    ...(options.dbPool ? { dbPool: options.dbPool } : {}),
  });
  app.log.info(
    { environment: appConfig.environment, port: appConfig.port, databaseConfig: 'valid' },
    'Startup configuration validated',
  );
  let shutdownPromise: Promise<void> | undefined;
  const onSignal = (signal: ShutdownSignal) => {
    void shutdown(signal);
  };
  const cleanupSignalListeners = () => {
    signalTarget.off('SIGINT', onSignal);
    signalTarget.off('SIGTERM', onSignal);
  };
  const shutdown = (signal: ShutdownSignal = 'SIGTERM'): Promise<void> => {
    if (!shutdownPromise) {
      shutdownPromise = (async () => {
        cleanupSignalListeners();
        app.log.info({ signal }, 'Orderly shutdown initiated');
        try {
          await app.close();
          app.log.info({ signal }, 'Orderly shutdown completed');
          exit(0);
        } catch (err) {
          app.log.error({ err, signal }, 'Error during orderly shutdown');
          exit(1);
        }
      })();
    }
    return shutdownPromise;
  };
  signalTarget.on('SIGINT', onSignal);
  signalTarget.on('SIGTERM', onSignal);
  try {
    await app.listen({ port: appConfig.port, host: appConfig.host });
  } catch (err) {
    cleanupSignalListeners();
    app.log.error(err);
    exit(1);
    return undefined;
  }
  return { shutdown };
};
const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectExecution) {
  void startServer();
}