import { FastifyInstance } from 'fastify';
import { ConfigError } from '../config/database.js';
import {
  AppError,
  AppErrorCode,
  ConfigurationAppError,
  sanitizeDiagnosticText,
} from './app-error.js';
interface MappedHttpError {
  statusCode: number;
  code: AppErrorCode;
  publicMessage: string;
  errorType: string;
  diagnosticDetail: string;
  stack?: string;
}
function isTrustedFrameworkValidationError(err: unknown): {
  isValidation: boolean;
  publicMessage: string;
  diagnosticDetail: string;
  errorType: string;
} {
  const fastifyErr = err as {
    code?: string;
    statusCode?: number;
    validation?: unknown;
    message?: string;
    name?: string;
  };
  if (Array.isArray(fastifyErr?.validation)) {
    const msg =
      typeof fastifyErr.message === 'string' && fastifyErr.message.trim().length > 0
        ? fastifyErr.message
        : 'Request validation failed';
    return {
      isValidation: true,
      publicMessage: msg,
      diagnosticDetail: sanitizeDiagnosticText(msg),
      errorType: fastifyErr.name ?? 'FastifyValidationError',
    };
  }
  if (
    fastifyErr?.code === 'FST_ERR_CTP_INVALID_JSON_BODY' ||
    (err instanceof SyntaxError && fastifyErr?.statusCode === 400)
  ) {
    const rawDetail =
      typeof fastifyErr?.message === 'string' && fastifyErr.message.trim().length > 0
        ? fastifyErr.message
        : 'Malformed JSON request body';
    return {
      isValidation: true,
      publicMessage: 'Malformed JSON request body',
      diagnosticDetail: sanitizeDiagnosticText(rawDetail),
      errorType: fastifyErr?.name ?? 'SyntaxError',
    };
  }
  return {
    isValidation: false,
    publicMessage: '',
    diagnosticDetail: '',
    errorType: '',
  };
}
function mapUnknownError(err: unknown): MappedHttpError {
  if (err instanceof AppError) {
    return {
      statusCode: err.statusCode,
      code: err.code,
      publicMessage: err.publicMessage,
      errorType: err.name,
      diagnosticDetail: sanitizeDiagnosticText(err.diagnosticDetail ?? err.message),
      ...(err.statusCode >= 500 && err.stack
        ? { stack: sanitizeDiagnosticText(err.stack) }
        : {}),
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
  const frameworkValidation = isTrustedFrameworkValidationError(err);
  if (frameworkValidation.isValidation) {
    return {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      publicMessage: frameworkValidation.publicMessage,
      errorType: frameworkValidation.errorType,
      diagnosticDetail: frameworkValidation.diagnosticDetail,
    };
  }
  const rawDiagnostic =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'Unexpected non-error throwable';
  return {
    statusCode: 500,
    code: 'INTERNAL_SERVER_ERROR',
    publicMessage: 'Internal Server Error',
    errorType: err instanceof Error ? err.name : 'UnknownError',
    diagnosticDetail: sanitizeDiagnosticText(rawDiagnostic),
    ...(err instanceof Error && err.stack
      ? { stack: sanitizeDiagnosticText(err.stack) }
      : {}),
  };
}
/**
 * Installs centralized global error and not-found handling at the Fastify
 * application boundary so every failure returns a stable, non-leaky contract
 * with x-request-id correlation and structured operator diagnostics.
 */
export function registerCentralErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    reply.header('x-request-id', request.id);
    request.log.warn(
      {
        requestId: request.id,
        method: request.method,
        url: request.url,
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
    const logPayload = {
      requestId: request.id,
      method: request.method,
      url: request.url,
      statusCode: mapped.statusCode,
      errorCode: mapped.code,
      errorType: mapped.errorType,
      diagnosticDetail: mapped.diagnosticDetail,
      ...(mapped.stack ? { stack: mapped.stack } : {}),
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
