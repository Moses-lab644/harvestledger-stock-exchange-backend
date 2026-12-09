import Fastify, { FastifyInstance, FastifyServerOptions } from 'fastify';
import { API_V1_PREFIX } from './contracts/v1/schemas.js';
import { v1ExchangeRoutes } from './routes/v1/exchange.js';
/**
 * Creates the Fastify application instance independently from server startup
 * so routes can be verified cleanly in automated tests via app.inject().
 *
 * JSON contracts:
 *   GET /health                  -> 200 { status: 'ok', service: 'harvestledger-exchange-api' }
 *   POST /api/v1/stock-snapshots -> 201 contract-placeholder snapshot response (persisted: false)
 *   POST /api/v1/warehouse-receipts -> 201 contract-placeholder receipt response (persisted: false)
 *   any other route              -> 404 { error: 'not_found', message: 'Route not found' }
 */
export function buildApp(opts: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify(opts);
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
