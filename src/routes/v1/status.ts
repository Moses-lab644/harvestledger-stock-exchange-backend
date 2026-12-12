import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  getV1DiscoveryRouteSchema,
  getV1HealthRouteSchema,
} from '../../contracts/v1/health-schemas.js';
import { sanitizeDiagnosticText } from '../../errors/app-error.js';
import { safeRouteLabel } from '../../errors/safe-logging.js';
import {
  PersistenceReadinessProbe,
  UnconfiguredPersistenceReadinessProbe,
} from '../../persistence/readiness.js';
export interface V1ReadinessSnapshot {
  status: 'ready' | 'http_ready_only' | 'not_ready';
  httpReady: true;
  databaseChecked: boolean;
  reason: string;
}
export interface V1StatusRouteOptions {
  readinessProbe?: PersistenceReadinessProbe;
  checkReadiness?: () => Promise<V1ReadinessSnapshot>;
}
export const v1StatusRoutes: FastifyPluginAsync<V1StatusRouteOptions> = async (
  app: FastifyInstance,
  opts,
) => {
  const probe = opts.readinessProbe ?? new UnconfiguredPersistenceReadinessProbe();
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
    if (opts.checkReadiness) {
      const legacy = await opts.checkReadiness();
      return reply.code(200).send({
        status: 'ok',
        service: 'harvestledger-exchange-api',
        apiVersion: 'v1',
        requestId: request.id,
        liveness: { status: 'alive' },
        readiness: legacy,
        timestamp: new Date().toISOString(),
      });
    }
    const reachability = await probe.checkReachable();
    if (!reachability.reachable) {
      request.log.warn(
        {
          requestId: request.id,
          method: request.method,
          route: safeRouteLabel(request),
          statusCode: 503,
          livenessStatus: 'alive',
          readinessStatus: 'not_ready',
          diagnosticDetail: sanitizeDiagnosticText(reachability.reason),
        },
        'Persistence readiness check reported dependency unreachable',
      );
      return reply.code(503).send({
        status: 'not_ready',
        service: 'harvestledger-exchange-api',
        apiVersion: 'v1',
        requestId: request.id,
        liveness: { status: 'alive' },
        readiness: {
          status: 'not_ready',
          httpReady: true,
          databaseChecked: true,
          reason: 'Persistence dependency is currently unreachable',
        },
        timestamp: new Date().toISOString(),
      });
    }
    if (reachability.checked) {
      return reply.code(200).send({
        status: 'ok',
        service: 'harvestledger-exchange-api',
        apiVersion: 'v1',
        requestId: request.id,
        liveness: { status: 'alive' },
        readiness: {
          status: 'ready',
          httpReady: true,
          databaseChecked: true,
          reason: reachability.reason,
        },
        timestamp: new Date().toISOString(),
      });
    }
    return reply.code(200).send({
      status: 'ok',
      service: 'harvestledger-exchange-api',
      apiVersion: 'v1',
      requestId: request.id,
      liveness: { status: 'alive' },
      readiness: {
        status: 'http_ready_only',
        httpReady: true,
        databaseChecked: false,
        reason: reachability.reason,
      },
      timestamp: new Date().toISOString(),
    });
  });
};