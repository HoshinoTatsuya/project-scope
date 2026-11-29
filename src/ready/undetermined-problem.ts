import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import type { ScopeProblem } from '../types/scope-problem.type';

/** The check did not run: the refusal reason with the text of the original error. */
export function undeterminedProblem(table: string | null, stage: string, error: unknown): ScopeProblem {
  return {
    code: SCOPE_PROBLEM.undetermined,
    table,
    detail: `${stage}: ${error instanceof Error ? error.message : String(error)}`,
  };
}
