import { createHash } from 'node:crypto';
import { isAbsolute, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import { SCOPE_PROBLEM_TEXT } from '../constants/scope-problem-text.constant';
import type { CheckRunState } from './check-run-state.type';
import { configLine } from './config-line';
import { logicalName } from './logical-name';
import { OWNER_WARNING_CODE } from './owner-warning-code.constant';

/**
 * The verdict as SARIF 2.1.0 (GitHub code scanning, GitLab through a converter):
 * - every finding code is a rule, listed always, with or without results: the rule ids are the codes;
 *   the warning `session-owns-table` is a rule too, its results `level: "warning"`;
 * - every result is `kind: "fail"`, `level: "error"` — "could not determine" too (rule
 *   `undetermined`): SARIF allows only `level: "none"` for other kinds, and that would read as clean;
 * - the physical location is the line of `scope.json` that the database fails to satisfy
 *   (`configLine`); with flags instead of a file there is only the logical location (the object);
 * - a run that did not check (a usage or connect error, an interrupt) has no results and
 *   `executionSuccessful: false` with the reason: an empty SARIF must not look like a clean scan;
 * - `partialFingerprints` hash code, table and detail (no host, no database): the same finding on two
 *   servers is one alert.
 */
export function checkSarif(state: CheckRunState, toolVersion: string): Record<string, unknown> {
  const codes: string[] = Object.values(SCOPE_PROBLEM);
  // The finding codes, then the warning codes: rules are listed whether or not a run has results for them.
  const rules: string[] = [...codes, OWNER_WARNING_CODE];
  const checked =
    state.outcome === 'ready' || state.outcome === 'not-ready' || state.outcome === 'undetermined';
  const undetermined = state.problems.some((problem) => problem.code === SCOPE_PROBLEM.undetermined);
  let artifact: { uri: string; uriBaseId?: string } | null = null;
  let listed: readonly string[] = [];
  if (state.configPath !== null && state.configText !== null) {
    const path = relative(state.sourceRoot, state.configPath);
    artifact =
      path.startsWith('..') || isAbsolute(path)
        ? { uri: pathToFileURL(state.configPath).href }
        : { uri: path.split(sep).map(encodeURIComponent).join('/'), uriBaseId: 'SRCROOT' };
    try {
      const parsed = JSON.parse(state.configText.replace(/^﻿/, '')) as { tables?: unknown };
      listed = Array.isArray(parsed.tables) ? parsed.tables.filter((table) => typeof table === 'string') : [];
    } catch {
      listed = [];
    }
  }
  const root = pathToFileURL(state.sourceRoot).href;
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'project-scope',
            version: toolVersion,
            informationUri: 'https://github.com/HoshinoTatsuya/project-scope',
            rules: rules.map((code) => ({
              id: code,
              name: code.replace(/(?:^|-)([a-z])/g, (_match, letter: string) => letter.toUpperCase()),
              shortDescription: {
                text:
                  code === OWNER_WARNING_CODE
                    ? 'The checked role owns a scope table (or is a member of its owner): with one statement it can switch the protection off'
                    : SCOPE_PROBLEM_TEXT[code as keyof typeof SCOPE_PROBLEM_TEXT],
              },
              helpUri: 'https://github.com/HoshinoTatsuya/project-scope#rls-pitfalls-checked-at-startup',
              defaultConfiguration: { level: code === OWNER_WARNING_CODE ? 'warning' : 'error' },
            })),
          },
        },
        invocations: [
          {
            executionSuccessful: checked && !undetermined,
            exitCode: state.exitCode,
            ...(state.error === null
              ? {}
              : { toolExecutionNotifications: [{ level: 'error', message: { text: state.error.message } }] }),
          },
        ],
        ...(artifact?.uriBaseId === undefined
          ? {}
          : { originalUriBaseIds: { SRCROOT: { uri: root.endsWith('/') ? root : `${root}/` } } }),
        results: [
          ...state.problems.map((problem) => ({ ...problem, level: 'error' })),
          ...state.warnings.map((warning) => ({ ...warning, level: 'warning' })),
        ].map((problem) => ({
          ruleId: problem.code,
          ruleIndex: rules.indexOf(problem.code),
          kind: 'fail',
          level: problem.level,
          message: { text: `${problem.table === null ? '' : `${problem.table}: `}${problem.detail}` },
          locations: [
            {
              ...(artifact === null || state.configText === null
                ? {}
                : {
                    physicalLocation: {
                      artifactLocation: artifact,
                      region: {
                        startLine: configLine(
                          state.configText,
                          problem,
                          listed,
                          state.scope?.maintenanceRole ?? null,
                        ),
                      },
                    },
                  }),
              logicalLocations: [
                {
                  fullyQualifiedName: logicalName(problem, state.checkedAs?.currentUser ?? null),
                  kind: 'resource',
                },
              ],
            },
          ],
          partialFingerprints: {
            'projectScopeFinding/v1': createHash('sha256')
              .update(`${problem.code}|${problem.table ?? ''}|${problem.detail}`)
              .digest('hex'),
          },
        })),
      },
    ],
  };
}
