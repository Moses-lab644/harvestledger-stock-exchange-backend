import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  getV1DiscoveryRouteSchema,
  getV1HealthRouteSchema,
} from '../../contracts/v1/health-schemas.js';
export interface V1ReadinessSnapshot {
  status: 'http_ready_only';
  httpReady: true;
  databaseChecked: false;
  reason: string;
}
export interface V1StatusRouteOptions {
  checkReadiness?: () => Promise<V1ReadinessSnapshot>;
}
const defaultReadinessCheck = async (): Promise<V1ReadinessSnapshot> => ({
  status: 'http_ready_only',
  httpReady: true,
  databaseChecked: false,
  reason:
    'PostgreSQL readiness probe is not implemented yet; process is ready for HTTP contract requests only.',
});
export const v1StatusRoutes: FastifyPluginAsync<V1StatusRouteOptions> = async (
  app: FastifyInstance,
  opts,
) => {
  const checkReadiness = opts.checkReadiness ?? defaultReadinessCheck;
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
    const readiness = await checkReadiness();
    return reply.code(200).send({
      status: 'ok',
      service: 'harvestledger-exchange-api',
      apiVersion: 'v1',
      requestId: request.id,
      liveness: {
        status: 'alive',
      },
      readiness,
      timestamp: new Date().toISOString(),
    });
  });
};
