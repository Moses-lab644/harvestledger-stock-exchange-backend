import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  createStockSnapshotRouteSchema,
  createWarehouseReceiptRouteSchema,
} from '../../contracts/v1/schemas.js';
interface CreateStockSnapshotBody {
  sourceMessageId: string;
  sourceVersion: string;
  supplierId: string;
  warehouseId: string;
  sku: string;
  unit: string;
  reportedQuantity: number;
  submittedAt: string;
}
interface CreateWarehouseReceiptBody {
  sourceMessageId: string;
  supplierId: string;
  externalReceiptRef: string;
  warehouseId: string;
  snapshotId: string;
  sku: string;
  unit: string;
  receivedQuantity: number;
  receivedAt: string;
}
const UNSUPPORTED_MEDIA_TYPE_RESPONSE = {
  error: {
    code: 'UNSUPPORTED_MEDIA_TYPE',
    message: 'Unsupported Media Type: expected application/json',
  },
} as const;
function isJsonContentType(contentTypeHeader: string | undefined): boolean {
  if (!contentTypeHeader) {
    return false;
  }
  const mediaType = contentTypeHeader.split(';')[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}
/**
 * Registers the /api/v1 contract-first endpoints.
 *
 * Boundary note: Persistence to PostgreSQL is NOT implemented yet.
 * Both write routes return deterministic contract-placeholder responses
 * explicitly marked with `persisted: false` and `persistenceMode: 'CONTRACT_PLACEHOLDER'`.
 */
export const v1ExchangeRoutes: FastifyPluginAsync = async (
  app: FastifyInstance
) => {
  // Enforce JSON-only media type before Fastify's built-in text/plain or JSON parsers run.
  app.addHook('onRequest', async (request, reply) => {
    if (!isJsonContentType(request.headers['content-type'])) {
      return reply.code(415).send(UNSUPPORTED_MEDIA_TYPE_RESPONSE);
    }
  });
  app.setErrorHandler((err, _request, reply) => {
    const fastifyErr = err as { statusCode?: number; message?: string };
    const statusCode = fastifyErr.statusCode ?? 500;
    const code =
      statusCode === 415
        ? 'UNSUPPORTED_MEDIA_TYPE'
        : statusCode === 400
          ? 'VALIDATION_ERROR'
          : 'INTERNAL_SERVER_ERROR';
    return reply.code(statusCode).send({
      error: {
        code,
        message:
          statusCode === 415
            ? UNSUPPORTED_MEDIA_TYPE_RESPONSE.error.message
            : (fastifyErr.message ?? 'Internal Server Error'),
      },
    });
  });
  app.post<{ Body: CreateStockSnapshotBody }>(
    '/stock-snapshots',
    { schema: createStockSnapshotRouteSchema },
    async (request, reply) => {
      const body = request.body;
      return reply.code(201).send({
        snapshotId: `snap_placeholder_${body.sourceMessageId}`,
        sourceMessageId: body.sourceMessageId,
        sourceVersion: body.sourceVersion,
        supplierId: body.supplierId,
        warehouseId: body.warehouseId,
        sku: body.sku,
        unit: body.unit,
        reportedQuantity: body.reportedQuantity,
        submittedAt: body.submittedAt,
        status: 'PENDING_RECEIPT',
        persisted: false,
        persistenceMode: 'CONTRACT_PLACEHOLDER',
        createdAt: '2026-12-09T06:30:02Z',
      });
    }
  );
  app.post<{ Body: CreateWarehouseReceiptBody }>(
    '/warehouse-receipts',
    { schema: createWarehouseReceiptRouteSchema },
    async (request, reply) => {
      const body = request.body;
      return reply.code(201).send({
        receiptId: `rcpt_placeholder_${body.externalReceiptRef}`,
        sourceMessageId: body.sourceMessageId,
        supplierId: body.supplierId,
        externalReceiptRef: body.externalReceiptRef,
        warehouseId: body.warehouseId,
        snapshotId: body.snapshotId,
        sku: body.sku,
        unit: body.unit,
        receivedQuantity: body.receivedQuantity,
        receivedAt: body.receivedAt,
        reconciliation: {
          reconciliationId: `rec_placeholder_${body.externalReceiptRef}`,
          reportedQuantity: body.receivedQuantity,
          receivedQuantity: body.receivedQuantity,
          varianceQuantity: 0,
          status: 'MATCHED',
        },
        persisted: false,
        persistenceMode: 'CONTRACT_PLACEHOLDER',
        createdAt: '2026-12-09T11:15:01Z',
      });
    }
  );
};
