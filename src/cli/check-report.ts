import type { CheckRunState } from './check-run-state.type';

/**
 * The JSON report (`schemaVersion: 1`, `schema/project-scope-report.v1.schema.json`): the same on
 * stdout and in `--json-file`, on every path (a usage error included). Keys in a fixed order; a
 * consumer ignores unknown keys and treats an unknown `outcome` as a failure.
 */
export function checkReport(state: CheckRunState, toolVersion: string): Record<string, unknown> {
  const byCode: Record<string, number> = {};
  for (const problem of state.problems) {
    byCode[problem.code] = (byCode[problem.code] ?? 0) + 1;
  }
  return {
    schemaVersion: 1,
    tool: 'project-scope',
    toolVersion,
    command: state.command,
    outcome: state.outcome,
    exitCode: state.exitCode,
    startedAt: state.startedAt.toISOString(),
    durationMs: Math.max(0, Math.round(state.finishedAt.getTime() - state.startedAt.getTime())),
    connection: state.connection,
    error: state.error,
    signal: state.signal,
    scope:
      state.scope === null
        ? null
        : {
            setting: state.scope.setting,
            column: state.scope.column,
            columnType: state.scope.columnType,
            tables: [...state.scope.tables],
            maintenanceRole: state.scope.maintenanceRole,
          },
    config: state.configPath,
    checkedAs: state.checkedAs,
    serverVersionNum: state.serverVersionNum,
    problems: state.problems.map((problem) => ({
      code: problem.code,
      table: problem.table,
      detail: problem.detail,
    })),
    warnings: state.warnings.map((warning) => ({
      code: warning.code,
      table: warning.table,
      detail: warning.detail,
    })),
    summary: {
      total: state.problems.length,
      warnings: state.warnings.length,
      undetermined: byCode.undetermined ?? 0,
      byCode,
    },
  };
}
