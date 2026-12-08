import type { CheckRunState } from './check-run-state.type';

/** The verdict in text for stdout: one headline and one line per finding. */
export function checkText(state: CheckRunState): string {
  const where =
    state.connection === null
      ? ''
      : ` on ${state.connection.host ?? 'localhost'}:${String(state.connection.port ?? 5432)}/${state.connection.database ?? ''}`;
  const who =
    state.checkedAs === null
      ? ''
      : ` as ${state.checkedAs.currentUser}${state.checkedAs.sessionUser === state.checkedAs.currentUser ? '' : ` (login ${state.checkedAs.sessionUser})`}`;
  const headline = {
    ready: 'ready',
    'not-ready': 'NOT READY',
    undetermined: 'COULD NOT DETERMINE',
    interrupted: 'INTERRUPTED',
  }[state.outcome as 'ready' | 'not-ready' | 'undetermined' | 'interrupted'];
  const lines = [
    `project-scope check: ${headline ?? state.outcome}, ${state.problems.length} problem${state.problems.length === 1 ? '' : 's'} (checked${who}${where})`,
    ...state.problems.map(
      (problem) =>
        `  [${problem.code}]${problem.table === null ? '' : ` ${problem.table}:`} ${problem.detail}`,
    ),
    ...state.warnings.map((warning) => `  warning [${warning.code}] ${warning.table}: ${warning.detail}`),
  ];
  return `${lines.join('\n')}\n`;
}
