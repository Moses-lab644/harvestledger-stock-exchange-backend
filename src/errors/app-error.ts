export type AppErrorCode =
  | 'VALIDATION_ERROR'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'SNAPSHOT_NOT_FOUND'
  | 'CONFLICT'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'UNPROCESSABLE_ENTITY'
  | 'CONFIGURATION_ERROR'
  | 'DEPENDENCY_UNAVAILABLE'
  | 'INTERNAL_SERVER_ERROR';
/**
 * Base class for expected application and operational errors.
 * Carries a safe public message for API clients alongside internal diagnostic context.
 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: AppErrorCode;
  readonly publicMessage: string;
  readonly diagnosticDetail?: string;
  constructor(params: {
    statusCode: number;
    code: AppErrorCode;
    publicMessage: string;
    diagnosticDetail?: string;
    cause?: unknown;
  }) {
    super(params.diagnosticDetail ?? params.publicMessage, { cause: params.cause });
    this.name = new.target.name;
    this.statusCode = params.statusCode;
    this.code = params.code;
    this.publicMessage = params.publicMessage;
    this.diagnosticDetail = params.diagnosticDetail;
  }
}
export class ValidationAppError extends AppError {
  constructor(publicMessage: string, diagnosticDetail?: string) {
    super({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      publicMessage,
      diagnosticDetail,
    });
  }
}
export class NotFoundAppError extends AppError {
  constructor(publicMessage = 'Stock snapshot not found', diagnosticDetail?: string) {
    super({
      statusCode: 404,
      code: 'SNAPSHOT_NOT_FOUND',
      publicMessage,
      diagnosticDetail,
    });
  }
}

export class UnsupportedMediaTypeAppError extends AppError {
  constructor(publicMessage = 'Unsupported Media Type: expected application/json') {
    super({
      statusCode: 415,
      code: 'UNSUPPORTED_MEDIA_TYPE',
      publicMessage,
    });
  }
}
export class ConflictAppError extends AppError {
  constructor(publicMessage: string, diagnosticDetail?: string) {
    super({
      statusCode: 409,
      code: 'CONFLICT',
      publicMessage,
      diagnosticDetail,
    });
  }
}
export class IdempotencyKeyReusedAppError extends AppError {
  constructor(diagnosticDetail?: string) {
    super({
      statusCode: 409,
      code: 'IDEMPOTENCY_KEY_REUSED',
      publicMessage: 'Idempotency-Key was already used with a different request payload',
      diagnosticDetail,
    });
  }
}export class UnprocessableDomainAppError extends AppError {
  constructor(publicMessage: string, diagnosticDetail?: string) {
    super({
      statusCode: 422,
      code: 'UNPROCESSABLE_ENTITY',
      publicMessage,
      diagnosticDetail,
    });
  }
}
export class ConfigurationAppError extends AppError {
  constructor(diagnosticDetail?: string, cause?: unknown) {
    super({
      statusCode: 500,
      code: 'CONFIGURATION_ERROR',
      publicMessage: 'Service configuration error',
      diagnosticDetail,
      cause,
    });
  }
}
export class DependencyUnavailableAppError extends AppError {
  constructor(diagnosticDetail?: string, cause?: unknown) {
    super({
      statusCode: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
      publicMessage: 'Service dependency unavailable',
      diagnosticDetail,
      cause,
    });
  }
}
/**
 * Redacts credentials inside PostgreSQL connection URLs before writing diagnostic logs.
 */
export function sanitizeDiagnosticText(value: string): string {
  return value.replace(
    /(postgres(?:ql)?:\/\/)([^:@\s]+):([^@\s]+)@/gi,
    '$1<redacted>:<redacted>@',
  );
}
