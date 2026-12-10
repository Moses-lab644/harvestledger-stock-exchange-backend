import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  createStockSnapshotRouteSchema,
  createWarehouseReceiptRouteSchema,
} from '../../contracts/v1/schemas.js';
import {
  CreateStockSnapshotBody,
  CreateWarehouseReceiptBody,
  IdempotencyHeader,
  createStockSnapshotHandler,
  createWarehouseReceiptHandler,
} from '../../handlers/v1/exchange-handlers.js';
import { ExchangeApplicationService } from '../../services/exchange-service.js';
export interface V1ExchangeRouteOptions {
  exchangeService: ExchangeApplicationService;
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
export const v1ExchangeRoutes: FastifyPluginAsync<V1ExchangeRouteOptions> = async (
  app: FastifyInstance,
  opts,
) => {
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
  app.post<{ Body: CreateStockSnapshotBody; Headers: IdempotencyHeader }>(
    '/stock-snapshots',
    { schema: createStockSnapshotRouteSchema },
    createStockSnapshotHandler(opts.exchangeService),
  );
  app.post<{ Body: CreateWarehouseReceiptBody; Headers: IdempotencyHeader }>(
    '/warehouse-receipts',
    { schema: createWarehouseReceiptRouteSchema },
    createWarehouseReceiptHandler(opts.exchangeService),
  );
};
