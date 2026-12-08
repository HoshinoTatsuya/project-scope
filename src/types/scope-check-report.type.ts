import type { ScopeProblem } from './scope-problem.type';

/** The answer of `checkScopeCatalog`: findings are data, not exceptions. */
export interface ScopeCheckReport {
  /** Empty means the isolation works for the role of the session. */
  readonly problems: readonly ScopeProblem[];
  /** The roles the check judged (`current_user`, `session_user`); null when they were not read. */
  readonly checkedAs: { readonly currentUser: string; readonly sessionUser: string } | null;
  /** `server_version_num` of the checked server; null when it was not read. */
  readonly serverVersionNum: number | null;
  /**
   * True when the ceiling expired, the signal aborted the check or a ROLLBACK failed: a query may still
   * run on the session (or on the reference session), or a transaction may be open. Close both, do not
   * reuse them.
   */
  readonly sessionUnusable: boolean;
}
