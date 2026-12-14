import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  createStockSnapshotRouteSchema,
  createWarehouseReceiptRouteSchema,
  getStockSnapshotRouteSchema,
} from '../../contracts/v1/schemas.js';
import { UnsupportedMediaTypeAppError } from '../../errors/app-error.js';
import {
  CreateStockSnapshotBody,
  CreateWarehouseReceiptBody,
  GetStockSnapshotParams,
  IdempotencyHeader,
  createStockSnapshotHandler,
  createWarehouseReceiptHandler,
  getStockSnapshotHandler,
} from '../../handlers/v1/exchange-handlers.js';
import { ExchangeApplicationService } from '../../services/exchange-service.js';
export interface V1ExchangeRouteOptions {
  exchangeService: ExchangeApplicationService;
}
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
  app.addHook('onRequest', async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD' && !isJsonContentType(request.headers['content-type'])) {
      throw new UnsupportedMediaTypeAppError();
    }
  });
  app.get<{ Params: GetStockSnapshotParams }>(
    '/stock-snapshots/:snapshotId',
    { schema: getStockSnapshotRouteSchema },
    getStockSnapshotHandler(opts.exchangeService),
  );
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