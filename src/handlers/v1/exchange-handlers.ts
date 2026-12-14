import { FastifyReply, FastifyRequest } from 'fastify';
import { ExchangeApplicationService } from '../../services/exchange-service.js';
export interface CreateStockSnapshotBody {
  sourceMessageId: string;
  sourceVersion: string;
  supplierId: string;
  warehouseId: string;
  sku: string;
  unit: string;
  reportedQuantity: number;
  submittedAt: string;
}
export interface CreateWarehouseReceiptBody {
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
export interface IdempotencyHeader {
  'idempotency-key'?: string;
}
export function createStockSnapshotHandler(service: ExchangeApplicationService) {
  return async (
    request: FastifyRequest<{ Body: CreateStockSnapshotBody; Headers: IdempotencyHeader }>,
    reply: FastifyReply,
  ) => {
    const { record, replayed } = await service.acceptStockSnapshot({
      idempotencyKey: request.headers['idempotency-key'],
      ...request.body,
    });
    return reply.code(replayed ? 200 : 201).send(record);
  };
}
export function createWarehouseReceiptHandler(service: ExchangeApplicationService) {
  return async (
    request: FastifyRequest<{ Body: CreateWarehouseReceiptBody; Headers: IdempotencyHeader }>,
    reply: FastifyReply,
  ) => {
    const result = await service.recordWarehouseReceipt({
      idempotencyKey: request.headers['idempotency-key'],
      ...request.body,
    });
    return reply.code(201).send(result);
  };
}
export interface GetStockSnapshotParams {
  snapshotId: string;
}
export function getStockSnapshotHandler(service: ExchangeApplicationService) {
  return async (
    request: FastifyRequest<{ Params: GetStockSnapshotParams }>,
    reply: FastifyReply,
  ) => {
    const snapshot = await service.getStockSnapshotById(request.params.snapshotId);
    return reply.code(200).send(snapshot);
  };
}