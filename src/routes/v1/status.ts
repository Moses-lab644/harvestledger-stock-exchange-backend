import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  getV1DiscoveryRouteSchema,
  getV1HealthRouteSchema,
} from '../../contracts/v1/health-schemas.js';
export const v1StatusRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  app.setErrorHandler((err, _request, reply) => {
    const fastifyErr = err as { statusCode?: number; message?: string };
    const statusCode = fastifyErr.statusCode ?? 500;
    const code = statusCode === 400 ? 'VALIDATION_ERROR' : 'INTERNAL_SERVER_ERROR';
    return reply.code(statusCode).send({
      error: {
        code,
        message: fastifyErr.message ?? 'Internal Server Error',
      },
    });
  });
  app.get('/', { schema: getV1DiscoveryRouteSchema }, async (request, reply) => {
    return reply.code(200).send({
      service: 'harvestledger-exchange-api',
      apiVersion: 'v1',
      requestId: request.id,
      endpoints: {
        health: '/api/v1/health',
        stockSnapshots: '/api/v1/stock-snapshots',
        warehouseReceipts: '/api/v1/warehouse-receipts',
      },
    });
  });
  app.get('/health', { schema: getV1HealthRouteSchema }, async (request, reply) => {
    return reply.code(200).send({
      status: 'ok',
      service: 'harvestledger-exchange-api',
      apiVersion: 'v1',
      requestId: request.id,
      liveness: {
        status: 'alive',
      },
      readiness: {
        status: 'http_ready_only',
        httpReady: true,
        databaseChecked: false,
        reason:
          'PostgreSQL readiness probe is not implemented yet; process is ready for HTTP contract requests only.',
      },
      timestamp: new Date().toISOString(),
    });
  });
};
