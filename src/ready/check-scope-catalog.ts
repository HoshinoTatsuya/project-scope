import { SCOPE_READY_LIMITS } from '../constants/scope-ready-limits.constant';
import type { ProjectScope } from '../types/project-scope.type';
import type { ReferenceSource } from '../types/reference-source.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import type { ScopeCheckOptions } from '../types/scope-check-options.type';
import type { ScopeCheckReport } from '../types/scope-check-report.type';
import { sessionProblems } from './session-problems';
import { undeterminedProblem } from './undetermined-problem';

/**
 * The readiness check of the scope isolation over ANY driver: `session` is one server session with
 * `query(text, values)` (a node-postgres `Client` as is; an adapter line for others, see the README),
 * under the role the application works with. The same implementation as `assertScopeReady`, which is
 * its pool front door.
 *
 * Findings are returned, never thrown; "could not determine" is a finding (`undetermined`), not a
 * pass: a session that is a pool in disguise, a session inside a transaction, a query that failed, the
 * ceiling or the signal. Throws only for invalid arguments.
 */
export async function checkScopeCatalog(
  session: ScopeCatalogSession,
  scope: ProjectScope,
  options: ScopeCheckOptions = {},
): Promise<ScopeCheckReport> {
  const timeoutMs = options.timeoutMs ?? SCOPE_READY_LIMITS.DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > SCOPE_READY_LIMITS.MAX_TIMEOUT_MS) {
    throw new Error(
      `checkScopeCatalog: timeoutMs must be an integer number of milliseconds from 1 to ${SCOPE_READY_LIMITS.MAX_TIMEOUT_MS}, got ${String(timeoutMs)}`,
    );
  }
  for (const [name, value] of [
    ['session', session],
    ['referenceSession', options.referenceSession ?? { query: () => undefined }],
  ] as const) {
    if (typeof value !== 'object' || value === null || typeof value.query !== 'function') {
      throw new TypeError(`checkScopeCatalog: ${name} must have query(text, values)`);
    }
  }
  if (
    typeof scope !== 'object' ||
    scope === null ||
    !Object.isFrozen(scope) ||
    typeof scope.policyName !== 'string' ||
    !Array.isArray(scope.tables)
  ) {
    throw new TypeError('checkScopeCatalog: scope must come from defineProjectScope');
  }
  const stopped = (reason: string, sessionUnusable: boolean): ScopeCheckReport =>
    Object.freeze({
      problems: Object.freeze([Object.freeze(undeterminedProblem(null, 'check', new Error(reason)))]),
      checkedAs: null,
      serverVersionNum: null,
      sessionUnusable,
    });
  if (options.signal?.aborted === true) {
    return stopped('interrupted before it started', false);
  }
  // After the stop no further query goes out: the check that is still running in the background
  // gets a refusal on its next call instead of a session that someone else may already use.
  let halt: Error | undefined;
  const guard = (target: ScopeCatalogSession): ScopeCatalogSession => ({
    query: async (text, values) => {
      if (halt !== undefined) {
        throw halt;
      }
      return target.query(text, values);
    },
  });
  let referenceBroken: Error | undefined;
  const referenceSession = options.referenceSession;
  const reference: ReferenceSource | undefined =
    referenceSession === undefined
      ? undefined
      : {
          label: 'referenceSession',
          open: async () => ({
            session: guard(referenceSession),
            release: (broken) => {
              referenceBroken = broken;
            },
          }),
        };
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const stop = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(`did not fit into ${timeoutMs} ms`), timeoutMs);
    onAbort = () => resolve('interrupted (the signal was aborted)');
    options.signal?.addEventListener('abort', onAbort, { once: true });
    // An abort between the entry check and this line (or from inside the first query) is not lost.
    if (options.signal?.aborted === true) {
      onAbort();
    }
  });
  const checks = sessionProblems(
    guard(session),
    scope,
    reference,
    'referenceSession (the CLI: --reference-url-env)',
    { deadline: performance.now() + timeoutMs, single: options.singleConnection === true },
  );
  let outcome: Awaited<typeof checks> | string;
  try {
    outcome = await Promise.race([checks, stop]);
  } finally {
    clearTimeout(timer);
    if (onAbort !== undefined) {
      options.signal?.removeEventListener('abort', onAbort);
    }
  }
  if (typeof outcome === 'string') {
    halt = new Error(`checkScopeCatalog stopped: ${outcome}`);
    checks.catch(() => undefined);
    return stopped(outcome, true);
  }
  return Object.freeze({
    problems: Object.freeze(outcome.problems.map((problem) => Object.freeze({ ...problem }))),
    checkedAs:
      outcome.state === null
        ? null
        : Object.freeze({ currentUser: outcome.state.currentUser, sessionUser: outcome.state.sessionUser }),
    serverVersionNum: outcome.state?.serverVersionNum ?? null,
    sessionUnusable: outcome.broken !== undefined || referenceBroken !== undefined,
  });
}
