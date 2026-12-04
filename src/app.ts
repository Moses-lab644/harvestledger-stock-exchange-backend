import Fastify, { FastifyInstance, FastifyServerOptions } from 'fastify';
/**
 * Creates the Fastify application instance independently from server startup
 * so routes can be verified cleanly in automated tests via app.inject().
 */
export function buildApp(opts: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify(opts);
  app.get('/health', async () => {
    return { status: 'ok', service: 'harvestledger-exchange-api' };
  });
  return app;
}
