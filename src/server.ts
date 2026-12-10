import { buildApp } from './app.js';
import { loadAppConfig } from './config/app-config.js';
import { ConfigError } from './config/database.js';
import { loadEnvFileIfPresent } from './env-file.js';
import { resolveStartupContext, validationFailureRecord } from './startup-log.js';
/**
 * Process startup entry point: validates environment configuration, builds the
 * composed Fastify application, and listens on the configured host and port.
 */
const start = async () => {
  const envFailure = loadEnvFileIfPresent();
  if (envFailure) {
    process.stderr.write(`${JSON.stringify(envFailure)}\n`);
    process.exitCode = 1;
    return;
  }
  const context = resolveStartupContext();
  let appConfig;
  try {
    appConfig = loadAppConfig(process.env, { requireDatabase: true });
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${JSON.stringify(validationFailureRecord(context, err))}\n`);
      process.exitCode = 1;
      return;
    }
    throw err;
  }
  const app = buildApp({ logger: true, config: appConfig });
  app.log.info(
    { environment: appConfig.environment, port: appConfig.port, databaseConfig: 'valid' },
    'Startup configuration validated',
  );
  try {
    await app.listen({ port: appConfig.port, host: appConfig.host });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};
start();
