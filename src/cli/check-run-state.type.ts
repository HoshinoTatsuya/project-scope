import type { ConnectionDisplay } from '../cli-kit/connection-display.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeProblem } from '../types/scope-problem.type';
import type { CheckOutcome } from './check-outcome.type';
import type { CheckRunError } from './check-run-error.type';
import type { CheckWarning } from './check-warning.type';

/** What one run of the CLI learned; every output (text, JSON, SARIF) is rendered from it. */
export interface CheckRunState {
  command: string | null;
  outcome: CheckOutcome;
  exitCode: number;
  startedAt: Date;
  finishedAt: Date;
  connection: ConnectionDisplay | null;
  error: CheckRunError | null;
  scope: ProjectScope | null;
  /** The absolute path of `--config`, its text (for SARIF lines); null with flags. */
  configPath: string | null;
  configText: string | null;
  sourceRoot: string;
  checkedAs: { readonly currentUser: string; readonly sessionUser: string } | null;
  serverVersionNum: number | null;
  problems: readonly ScopeProblem[];
  /** Warnings: not a finding unless `--fail-on-warnings` (`CheckWarning`). */
  warnings: readonly CheckWarning[];
  signal: string | null;
}
