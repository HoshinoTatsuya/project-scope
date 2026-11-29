import type { ScopeProblem } from '../types/scope-problem.type';

/** Scope isolation does not work: the list of reasons is in `problems`, each with its own code. */
export class ScopeNotReadyError extends Error {
  override readonly name = 'ScopeNotReadyError';
  readonly problems: readonly ScopeProblem[];

  constructor(problems: readonly ScopeProblem[]) {
    super(
      `scope isolation is not ready (${problems.length}):\n${problems
        .map(
          (problem) =>
            `  - [${problem.code}]${problem.table === null ? '' : ` ${problem.table}:`} ${problem.detail}`,
        )
        .join('\n')}`,
    );
    this.problems = Object.freeze(problems.map((problem) => Object.freeze({ ...problem })));
  }
}
