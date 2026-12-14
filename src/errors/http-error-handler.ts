import { FastifyInstance } from 'fastify';
import { ConfigError } from '../config/database.js';
import {
  AppError,
  AppErrorCode,
  ConfigurationAppError,
  sanitizeDiagnosticText,
} from './app-error.js';
import { safeRouteLabel } from './safe-logging.js';
interface MappedHttpError {
  statusCode: number;
  code: AppErrorCode;
  publicMessage: string;
  errorType: string;
  diagnosticDetail: string;
}
function mapTrustedFrameworkClientError(err: unknown): MappedHttpError | null {
  const fastifyErr = err as {
    code?: string;
    validation?: unknown;
    validationContext?: unknown;
    message?: string;
    name?: string;
  };
  if (
    fastifyErr?.code === 'FST_ERR_VALIDATION' &&
    Array.isArray(fastifyErr.validation) &&
    typeof fastifyErr.validationContext === 'string'
  ) {
    const msg =
      typeof fastifyErr.message === 'string' && fastifyErr.message.trim().length > 0
        ? fastifyErr.message
        : 'Request validation failed';
    return {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      publicMessage: msg,
      errorType: fastifyErr.name ?? 'FastifyValidationError',
      diagnosticDetail: sanitizeDiagnosticText(msg),
    };
  }
  if (fastifyErr?.code === 'FST_ERR_CTP_INVALID_JSON_BODY') {
    return {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      publicMessage: 'Malformed JSON request body',
      errorType: fastifyErr.name ?? 'FastifyJsonSyntaxError',
      diagnosticDetail: 'Malformed JSON request body',
    };
  }
  if (fastifyErr?.code === 'FST_ERR_CTP_EMPTY_JSON_BODY') {
    return {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      publicMessage: 'Empty JSON request body',
      errorType: fastifyErr.name ?? 'FastifyEmptyJsonBodyError',
      diagnosticDetail: 'Empty JSON request body',
    };
  }
  if (fastifyErr?.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
    return {
      statusCode: 413,
      code: 'PAYLOAD_TOO_LARGE',
      publicMessage: 'Request body exceeds maximum allowed size',
      errorType: fastifyErr.name ?? 'FastifyBodyTooLargeError',
      diagnosticDetail: 'Request body exceeds maximum allowed size',
    };
  }
  return null;
}
function mapUnknownError(err: unknown): MappedHttpError {
  if (err instanceof AppError) {
    return {
      statusCode: err.statusCode,
      code: err.code,
      publicMessage: err.publicMessage,
      errorType: err.name,
      diagnosticDetail: sanitizeDiagnosticText(err.diagnosticDetail ?? err.publicMessage),
    };
  }
  if (err instanceof ConfigError) {
    const wrapped = new ConfigurationAppError(
      `Invalid configuration setting: ${err.setting ?? 'unknown'}`,
      err,
    );
    return {
      statusCode: wrapped.statusCode,
      code: wrapped.code,
      publicMessage: wrapped.publicMessage,
      errorType: err.name,
      diagnosticDetail: wrapped.diagnosticDetail ?? wrapped.publicMessage,
    };
  }
  const frameworkClientError = mapTrustedFrameworkClientError(err);
  if (frameworkClientError) {
    return frameworkClientError;
  }
  const pgLike = err as { code?: unknown; name?: unknown; message?: unknown };
  const pgCode =
    typeof pgLike?.code === 'string' && /^[0-9A-Z]{5}$/.test(pgLike.code)
      ? pgLike.code
      : undefined;
  const safeDetail = pgCode
    ? `Unexpected database failure (SQLSTATE ${pgCode})`
    : 'Unhandled runtime exception';
  return {
    statusCode: 500,
    code: 'INTERNAL_SERVER_ERROR',
    publicMessage: 'Internal Server Error',
    errorType: err instanceof Error ? err.name : 'UnknownError',
    diagnosticDetail: safeDetail,
  };
}
function extractSafeSnapshotMetadata(body: unknown): Record<string, string> | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return undefined;
  }
  const record = body as Record<string, unknown>;
  const safe: Record<string, string> = {};
  for (const key of ['supplierId', 'warehouseId', 'sku', 'sourceMessageId', 'sourceVersion'] as const) {
    const val = record[key];
    if (typeof val === 'string' && val.trim().length > 0 && val.length <= 128) {
      safe[key] = sanitizeDiagnosticText(val.trim());
    }
  }
  return Object.keys(safe).length > 0 ? safe : undefined;
}
/**
 * Installs centralized global error and not-found handling at the Fastify
 * application boundary so every failure returns a stable, non-leaky contract
 * with x-request-id correlation and safe structured operator diagnostics.
 */
export function registerCentralErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    reply.header('x-request-id', request.id);
    request.log.warn(
      {
        requestId: request.id,
        method: request.method,
        route: safeRouteLabel(request),
        statusCode: 404,
        errorCode: 'NOT_FOUND',
      },
      'Route not found',
    );
    return reply.code(404).send({ error: 'not_found', message: 'Route not found' });
  });
  app.setErrorHandler((err, request, reply) => {
    const mapped = mapUnknownError(err);
    reply.header('x-request-id', request.id);
    const pgCode =
      typeof (err as { code?: unknown })?.code === 'string' &&
      /^[0-9A-Z]{5}$/.test(String((err as { code?: unknown }).code))
        ? String((err as { code?: unknown }).code)
        : undefined;
    const rawOp = (err as { operation?: unknown })?.operation;
    const operation = typeof rawOp === 'string' && rawOp.trim().length > 0 ? sanitizeDiagnosticText(rawOp.trim()) : undefined;
    const requestContext = extractSafeSnapshotMetadata(request.body);
    const logPayload = {
      requestId: request.id,
      method: request.method,
      route: safeRouteLabel(request),
      statusCode: mapped.statusCode,
      errorCode: mapped.code,
      errorType: mapped.errorType,
      diagnosticDetail: mapped.diagnosticDetail,
      ...(operation ? { operation } : {}),
      ...(pgCode ? { pgCode } : {}),
      ...(requestContext ? { requestContext } : {}),
    };
    if (mapped.statusCode >= 500) {
      request.log.error(logPayload, 'Request failed with server or dependency error');
    } else {
      request.log.warn(logPayload, 'Request rejected due to client error');
    }
    return reply.code(mapped.statusCode).send({
      error: {
        code: mapped.code,
        message: mapped.publicMessage,
      },
    });
  });
}