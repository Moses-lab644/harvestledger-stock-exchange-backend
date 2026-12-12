import { sanitizeDiagnosticText } from '../errors/app-error.js';
import { PostgresPoolLike } from './postgres-pool.js';
export interface PersistenceReachabilityResult {
  reachable: boolean;
  checked: boolean;
  reason: string;
}
export interface PersistenceReadinessProbe {
  checkReachable(): Promise<PersistenceReachabilityResult>;
}
export class PostgresPersistenceReadinessProbe implements PersistenceReadinessProbe {
  constructor(private readonly pool: Pick<PostgresPoolLike, 'query'>) {}
  async checkReachable(): Promise<PersistenceReachabilityResult> {
    try {
      await this.pool.query('SELECT 1 AS ok');
      return {
        reachable: true,
        checked: true,
        reason: 'PostgreSQL connectivity verified',
      };
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : 'PostgreSQL connectivity check failed';
      return {
        reachable: false,
        checked: true,
        reason: sanitizeDiagnosticText(rawMessage),
      };
    }
  }
}
export class UnconfiguredPersistenceReadinessProbe implements PersistenceReadinessProbe {
  async checkReachable(): Promise<PersistenceReachabilityResult> {
    return {
      reachable: true,
      checked: false,
      reason:
        'PostgreSQL readiness probe is not implemented yet; process is ready for HTTP contract requests only.',
    };
  }
}
export class SimulatedPersistenceReadinessProbe implements PersistenceReadinessProbe {
  private reachable = true;
  private diagnosticReason = 'Simulated persistence dependency reachable';
  setUnreachable(diagnosticReason = 'Simulated persistence connection failure'): void {
    this.reachable = false;
    this.diagnosticReason = diagnosticReason;
  }
  setReachable(): void {
    this.reachable = true;
    this.diagnosticReason = 'Simulated persistence dependency reachable';
  }
  async checkReachable(): Promise<PersistenceReachabilityResult> {
    return {
      reachable: this.reachable,
      checked: true,
      reason: this.diagnosticReason,
    };
  }
}