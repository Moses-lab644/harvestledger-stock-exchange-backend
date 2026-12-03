import Fastify, { FastifyInstance, FastifyServerOptions } from 'fastify';

export function buildApp(opts: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify(opts);

  app.get('/health', async () => {
    return { status: 'ok', service: 'harvestledger-exchange-api' };
  });

  return app;
}
