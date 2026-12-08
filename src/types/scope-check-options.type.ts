import type { ScopeCatalogSession } from './scope-catalog-session.type';

export interface ScopeCheckOptions {
  /**
   * The ceiling of the whole check, ms (30 000 by default, at most 2^31−1). When it expires the check
   * stops issuing queries and reports `undetermined`; the session is then unusable (a query may still
   * run on it, or the reference transaction may be open): close it.
   */
  readonly timeoutMs?: number;
  /**
   * A session on which the policy reference is built (a temporary table in a rolled back
   * transaction). By default the checked session. For a hot standby in recovery (writing is
   * impossible) — a session on the primary of the same database.
   */
  readonly referenceSession?: ScopeCatalogSession;
  /** Aborting stops the check like the ceiling does: `undetermined`, the session unusable. */
  readonly signal?: AbortSignal;
}
