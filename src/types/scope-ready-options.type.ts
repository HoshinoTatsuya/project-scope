import type { Pool } from 'pg';

export interface ScopeReadyOptions {
  /**
   * The ceiling of the whole check, ms (30 000 by default): waiting for a pool connection and
   * the queries. If it does not fit, it is an `undetermined` refusal, not a hung startup.
   */
  readonly timeoutMs?: number;
  /**
   * The pool on which the policy reference is built (a temporary table in a rolled back
   * transaction). By default the checked pool. For a replica in recovery
   * (writing is impossible at all) — the pool of the primary server of the same database.
   */
  readonly canonicalFrom?: Pool;
}
