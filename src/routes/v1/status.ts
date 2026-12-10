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
  app.setErrorHandler((err, _request, reply) => {
    const fastifyErr = err as { statusCode?: number; validation?: unknown; message?: string };
    const isValidationError = fastifyErr.statusCode === 400 || Boolean(fastifyErr.validation);
    const statusCode = isValidationError ? 400 : 500;
    const code = statusCode === 400 ? 'VALIDATION_ERROR' : 'INTERNAL_SERVER_ERROR';
    return reply.code(statusCode).send({
      error: {
        code,
        message:
          statusCode === 400
            ? (fastifyErr.message ?? 'Validation Error')
            : 'Internal Server Error',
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
