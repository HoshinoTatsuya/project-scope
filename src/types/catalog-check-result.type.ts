import type { ScopeProblem } from './scope-problem.type';
import type { SessionState } from './session-state.type';

/** The outcome of one pass of the check on a session (`sessionProblems`). */
export interface CatalogCheckResult {
  readonly problems: ScopeProblem[];
  /** The session is unusable (its ROLLBACK failed): close it, do not reuse it. */
  readonly broken: Error | undefined;
  /** Null when the session state could not be read. */
  readonly state: SessionState | null;
}
