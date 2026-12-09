import Fastify, { FastifyInstance, FastifyServerOptions } from 'fastify';
/**
 * Creates the Fastify application instance independently from server startup
 * so routes can be verified cleanly in automated tests via app.inject().
 *
 * JSON contracts:
 *   GET /health     -> 200 { status: 'ok', service: 'harvestledger-exchange-api' }
 *   any other route -> 404 { error: 'not_found', message: 'Route not found' }
 */
export function buildApp(opts: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify(opts);
  app.get('/health', async () => {
    return { status: 'ok', service: 'harvestledger-exchange-api' };
  });
  // Fixed, small response for unknown routes. It deliberately does not echo
  // the requested URL back to the client.
  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send({ error: 'not_found', message: 'Route not found' });
  });
  return app;
}