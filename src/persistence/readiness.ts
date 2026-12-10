export interface PersistenceReachabilityResult {
  reachable: boolean;
  checked: boolean;
  reason: string;
}
/**
 * Narrow dependency boundary for reporting whether persistence is reachable.
 * Allows readiness behavior and failure recovery to be tested via dependency
 * injection before real PostgreSQL pool checks are wired.
 */
export interface PersistenceReadinessProbe {
  checkReachable(): Promise<PersistenceReachabilityResult>;
}
/**
 * Development-safe default probe for this sprint: reports HTTP process readiness
 * honestly without pretending an unimplemented database check proves PostgreSQL health.
 */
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
/**
 * Stateful test double that simulates persistence outages and recovery
 * through dependency injection without modifying route code.
 */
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