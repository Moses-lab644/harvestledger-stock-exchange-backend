import Fastify, { FastifyInstance, FastifyServerOptions } from 'fastify';
import { API_V1_PREFIX } from './contracts/v1/schemas.js';
import { v1ExchangeRoutes } from './routes/v1/exchange.js';
/**
 * Creates the Fastify application instance independently from server startup
 * so routes can be verified cleanly in automated tests via app.inject().
 *
 * Configures Ajv with `removeAdditional: false` and `coerceTypes: false` so the
 * HTTP boundary strictly rejects unknown body properties and type-coerced values
 * (such as numeric strings) instead of silently mutating incoming requests.
 */
export function buildApp(opts: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify({
    ...opts,
    ajv: {
      ...opts.ajv,
      customOptions: {
        removeAdditional: false,
        coerceTypes: false,
        ...opts.ajv?.customOptions,
      },
    },
  });
  app.get('/health', async () => {
    return { status: 'ok', service: 'harvestledger-exchange-api' };
  });
  app.register(v1ExchangeRoutes, { prefix: API_V1_PREFIX });
  // Fixed, small response for unknown routes (including unversioned or unimplemented future versions).
  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send({ error: 'not_found', message: 'Route not found' });
  });
  return app;
}
