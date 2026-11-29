import type { ScopeProblemCode } from './scope-problem-code.type';

/** One reason why the scope isolation is not ready. */
export interface ScopeProblem {
  readonly code: ScopeProblemCode;
  /** The table (or `table/partition`) the reason concerns; null means the role or the session. */
  readonly table: string | null;
  readonly detail: string;
}
