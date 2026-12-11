import { FastifyInstance, FastifyPluginAsync } from 'fastify';
export const healthRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  app.get('/health', async () => {
    return { status: 'ok', service: 'harvestledger-exchange-api' };
  });
};
