import type { FastifyServerOptions } from 'fastify';
interface RequestLike {
  method?: string;
  is404?: boolean;
  routeOptions?: { url?: string };
  host?: string;
  hostname?: string;
  ip?: string;
}
/**
 * Safe label for logs: the matched route pattern (for example /v1/receipts/:id),
 * or a fixed label when no route matched. Never the raw URL, because the query
 * string can carry private values.
 */
export function safeRouteLabel(request: RequestLike): string {
  if (request.is404) {
    return '(unmatched)';
  }
  return request.routeOptions?.url ?? '(unmatched)';
}
function safeRequestSerializer(request: RequestLike) {
  return {
    method: request.method,
    route: safeRouteLabel(request),
    host: request.host ?? request.hostname,
    remoteAddress: request.ip,
  };
}
/**
 * Replaces Fastify's default request serializer (which prints the full URL,
 * including the query string) in the application logger configuration.
 * A ready-made logger instance cannot be reconfigured and is returned unchanged.
 */
export function withSafeRequestSerializer(
  logger: FastifyServerOptions['logger'],
): FastifyServerOptions['logger'] {
  if (!logger) {
    return logger;
  }
  if (logger === true) {
    return { serializers: { req: safeRequestSerializer } } as unknown as FastifyServerOptions['logger'];
  }
  if (typeof (logger as { info?: unknown }).info === 'function') {
    return logger;
  }
  const options = logger as { serializers?: Record<string, unknown> };
  return {
    ...options,
    serializers: { ...options.serializers, req: safeRequestSerializer },
  } as unknown as FastifyServerOptions['logger'];
}