import type { OWNER_WARNING_CODE } from './owner-warning-code.constant';

/**
 * A warning of `project-scope check`: not a hole the policies have now, but one a single statement opens. It does
 * not change the exit code unless `--fail-on-warnings` is given.
 */
export interface CheckWarning {
  /** `session-owns-table`: the checked role owns the scope table (or is a member of its owner). */
  readonly code: typeof OWNER_WARNING_CODE;
  readonly table: string;
  readonly detail: string;
}
