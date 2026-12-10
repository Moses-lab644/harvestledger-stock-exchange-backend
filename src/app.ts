import { randomUUID } from 'node:crypto';
import Fastify, { FastifyInstance, FastifyServerOptions } from 'fastify';
import { AppConfig, loadAppConfig } from './config/app-config.js';
import { API_V1_PREFIX } from './contracts/v1/schemas.js';
import {
  ExchangePersistenceBoundary,
  PlaceholderExchangePersistence,
} from './persistence/exchange-repository.js';
import { healthRoutes } from './routes/health.js';
import { v1ExchangeRoutes } from './routes/v1/exchange.js';
import { v1StatusRoutes } from './routes/v1/status.js';
import { ExchangeApplicationService } from './services/exchange-service.js';
export interface BuildAppOptions extends FastifyServerOptions {
  config?: AppConfig;
  persistence?: ExchangePersistenceBoundary;
  exchangeService?: ExchangeApplicationService;
}
/**
 * Composition root: wires configuration, request correlation, structured logging,
 * persistence interfaces, application services, and HTTP route registrars into a
 * configured Fastify application instance without binding to a network socket.
 */
export function buildApp(opts: BuildAppOptions = {}): FastifyInstance {
  const { config: _config, persistence, exchangeService, ...fastifyOpts } = opts;
  const resolvedConfig = _config ?? loadAppConfig();
  void resolvedConfig;
  const resolvedPersistence = persistence ?? new PlaceholderExchangePersistence();
  const resolvedService =
    exchangeService ?? new ExchangeApplicationService(resolvedPersistence);
  const app = Fastify({
    requestIdHeader: 'x-request-id',
    genReqId: () => randomUUID(),
    ...fastifyOpts,
    ajv: {
      ...fastifyOpts.ajv,
      customOptions: {
        removeAdditional: false,
        coerceTypes: false,
        ...fastifyOpts.ajv?.customOptions,
      },
    },
  } as FastifyServerOptions);
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id);
    return payload;
  });
  app.addHook('onResponse', async (request, reply) => {
    request.log.info(
      {
        requestId: request.id,
        method: request.method,
        url: request.url,
        statusCode: reply.statusCode,
      },
      'HTTP request completed',
    );
  });
  app.register(healthRoutes);
  app.register(v1StatusRoutes, { prefix: API_V1_PREFIX });
  app.register(v1ExchangeRoutes, {
    prefix: API_V1_PREFIX,
    exchangeService: resolvedService,
  });
  app.setNotFoundHandler((request, reply) => {
    request.log.warn(
      { requestId: request.id, method: request.method, url: request.url, statusCode: 404 },
      'Route not found',
    );
    return reply.code(404).send({ error: 'not_found', message: 'Route not found' });
  });
  return app;
}
