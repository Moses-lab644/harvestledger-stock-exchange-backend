import { randomUUID } from 'node:crypto';
import Fastify, { FastifyInstance, FastifyServerOptions } from 'fastify';
import { AppConfig, SnapshotQualityPolicyConfig, loadAppConfig } from './config/app-config.js';
import { API_V1_PREFIX } from './contracts/v1/schemas.js';
import { registerCentralErrorHandling } from './errors/http-error-handler.js';
import { safeRouteLabel, withSafeRequestSerializer } from './errors/safe-logging.js';
import {
  ExchangePersistenceBoundary,
  PlaceholderExchangePersistence,
  PostgresExchangePersistence,
} from './persistence/exchange-repository.js';
import {
  CreatePostgresPoolOptions,
  PostgresPoolLike,
  createPostgresPool,
} from './persistence/postgres-pool.js';
import {
  PersistenceReadinessProbe,
  PostgresPersistenceReadinessProbe,
  UnconfiguredPersistenceReadinessProbe,
} from './persistence/readiness.js';
import { healthRoutes } from './routes/health.js';
import { v1ExchangeRoutes } from './routes/v1/exchange.js';
import { v1StatusRoutes } from './routes/v1/status.js';
import { ExchangeApplicationService } from './services/exchange-service.js';
export interface BuildAppOptions extends FastifyServerOptions {
  config?: AppConfig;
  dbPool?: PostgresPoolLike;
  poolOptions?: CreatePostgresPoolOptions;
  persistence?: ExchangePersistenceBoundary;
  readinessProbe?: PersistenceReadinessProbe;
  exchangeService?: ExchangeApplicationService;
  snapshotPolicy?: SnapshotQualityPolicyConfig;
  now?: () => Date;
}
export function buildApp(opts: BuildAppOptions = {}): FastifyInstance {
  const {
    config,
    dbPool,
    poolOptions,
    persistence,
    readinessProbe,
    exchangeService,
    snapshotPolicy,
    now,
    ...fastifyOpts
  } = opts;
  const resolvedConfig = config ?? loadAppConfig();
  const managedPool: PostgresPoolLike | undefined =
    dbPool ??
    (resolvedConfig.database
      ? createPostgresPool(resolvedConfig.database, poolOptions)
      : undefined);
  const resolvedPersistence = persistence ?? (managedPool ? new PostgresExchangePersistence(managedPool) : new PlaceholderExchangePersistence());
  const resolvedReadinessProbe =
    readinessProbe ??
    (managedPool
      ? new PostgresPersistenceReadinessProbe(managedPool)
      : new UnconfiguredPersistenceReadinessProbe());
  const resolvedService =
    exchangeService ??
    new ExchangeApplicationService(resolvedPersistence, {
      snapshotPolicy: snapshotPolicy ?? resolvedConfig.snapshotPolicy,
      now,
    });
  const app = Fastify({
    requestIdHeader: 'x-request-id',
    genReqId: () => randomUUID(),
    ...fastifyOpts,
    logger: withSafeRequestSerializer(fastifyOpts.logger),
    ajv: {
      ...fastifyOpts.ajv,
      customOptions: {
        removeAdditional: false,
        coerceTypes: false,
        ...fastifyOpts.ajv?.customOptions,
      },
    },
  } as FastifyServerOptions);
  if (managedPool) {
    app.addHook('onClose', async () => {
      await managedPool.end();
    });
  }
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id);
    return payload;
  });
  app.addHook('onResponse', async (request, reply) => {
    request.log.info(
      {
        requestId: request.id,
        method: request.method,
        route: safeRouteLabel(request),
        statusCode: reply.statusCode,
      },
      'HTTP request completed',
    );
  });
  registerCentralErrorHandling(app);
  app.register(healthRoutes);
  app.register(v1StatusRoutes, {
    prefix: API_V1_PREFIX,
    readinessProbe: resolvedReadinessProbe,
  });
  app.register(v1ExchangeRoutes, {
    prefix: API_V1_PREFIX,
    exchangeService: resolvedService,
  });
  return app;
}