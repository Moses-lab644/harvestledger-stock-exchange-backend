import { createHash } from 'node:crypto';
import { IdempotencyKeyReusedAppError } from '../errors/app-error.js';
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([k, v]) => [k, canonicalize(v)]));
  }
  return value;
}
/** SHA-256 over the payload with sorted keys, so property order never changes the result. */
export function fingerprintPayload(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(payload))).digest('hex');
}
interface Entry<T> {
  fingerprint: string;
  result: Promise<T>;
}
/**
 * Process-local idempotency registry. The first request for a key claims it before any
 * await, so concurrent duplicates replay the same result instead of writing twice.
 * The idempotency_records table (request_fingerprint column) is the durable counterpart.
 */
export class InMemoryIdempotencyRegistry<T> {
  private readonly entries = new Map<string, Entry<T>>();
  async execute(
    scope: string,
    key: string,
    fingerprint: string,
    work: () => Promise<T>,
  ): Promise<{ result: T; replayed: boolean }> {
    const id = `${scope}:${key}`;
    const existing = this.entries.get(id);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new IdempotencyKeyReusedAppError(`Idempotency key reused with a different payload on ${scope}`);
      }
      return { result: await existing.result, replayed: true };
    }
    const result = work();
    this.entries.set(id, { fingerprint, result });
    try {
      return { result: await result, replayed: false };
    } catch (err) {
      this.entries.delete(id);
      throw err;
    }
  }
}