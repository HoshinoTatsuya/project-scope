import type { CanonicalPolicy } from '../types/canonical-policy.type';
import type { CatalogCheckResult } from '../types/catalog-check-result.type';
import type { CheckLease } from '../types/check-lease.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { ReferenceSource } from '../types/reference-source.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import type { ScopeProblem } from '../types/scope-problem.type';
import type { SessionState } from '../types/session-state.type';
import { canonicalPolicy } from './canonical-policy';
import { catalogProblems } from './catalog-problems';
import { checkStep } from './check-step';
import { ownerRightsProblems } from './owner-rights-problems';
import { roleProblems } from './role-problems';
import { sessionState } from './session-state';
import { undeterminedProblem } from './undetermined-problem';

/**
 * The check on ONE session — the single implementation behind both front doors
 * (`assertScopeReady` over a pool, `checkScopeCatalog` over any driver):
 * 1. the session preconditions: two statements, each its own transaction (`now()` differs between them; inside a
 *    transaction it does not), on the same backend (`pg_backend_pid()`). Otherwise nothing
 *    else runs: a ROLLBACK of a step would end the caller's transaction, and the role check
 *    would judge settings of a transaction as session ones;
 * 2. the session roles, the policy reference (on `reference` when given), the pass over the catalog, the code with
 *    owner rights and the user mappings, each in a transaction of its own (`checkStep`). A step that did not
 *    run is `undetermined`, the other steps still go;
 * 3. the backend at the end is the one of the start.
 *
 * `single`: the session is known to be one client connection. Then the backends are not compared: behind a
 * transaction-mode pooler consecutive transactions run on different ones, and all of them serve this role.
 *
 * `now()` and not `now() = statement_timestamp()`: in the extended query protocol (any query with
 * parameters) the statement time is taken at Execute, after the transaction began at Parse, so that
 * comparison is false in autocommit too (measured on Postgres 17).
 */
export async function sessionProblems(
  session: ScopeCatalogSession,
  scope: ProjectScope,
  reference: ReferenceSource | undefined,
  referenceHint: string,
  options: { readonly deadline: number; readonly single: boolean },
): Promise<CatalogCheckResult> {
  const refused = (state: SessionState | null, stage: string, error: unknown): CatalogCheckResult => ({
    problems: [undeterminedProblem(null, stage, error)],
    broken: undefined,
    state,
  });
  const otherBackend = new Error(
    'the queries ran on different server sessions: pass one connection, not a pool (one connection through a transaction-mode pooler: checkScopeCatalog with singleConnection: true)',
  );
  let start: SessionState;
  let next: SessionState;
  try {
    start = await sessionState(session);
    next = await sessionState(session);
  } catch (error) {
    return refused(null, 'session state', error);
  }
  if (!options.single && next.pid !== start.pid) {
    return refused(start, 'session', otherBackend);
  }
  if (next.pid === start.pid && next.at === start.at) {
    return refused(
      start,
      'session',
      new Error(
        'the session is inside a transaction: the check must run in autocommit (it judges settings outside a transaction and rolls back its own steps)',
      ),
    );
  }
  const problems: ScopeProblem[] = [];
  const lease: CheckLease = { deadline: options.deadline, broken: undefined };
  const step = async (stage: string, work: () => Promise<ScopeProblem[]>): Promise<void> => {
    try {
      if (lease.broken !== undefined) {
        throw lease.broken;
      }
      problems.push(...(await checkStep(session, lease, work)));
    } catch (error) {
      problems.push(undeterminedProblem(null, stage, error));
    }
  };
  await step('role and session', () => roleProblems(session, scope));
  let canonical: CanonicalPolicy | undefined;
  let other: Awaited<ReturnType<ReferenceSource['open']>> | undefined;
  let referenceSession: ScopeCatalogSession | undefined = session;
  if (reference !== undefined) {
    try {
      other = await reference.open();
      referenceSession = other.session;
    } catch (error) {
      referenceSession = undefined;
      problems.push(undeterminedProblem(null, `${reference.label} connection`, error));
    }
  }
  if (referenceSession !== undefined) {
    const built = await canonicalPolicy(referenceSession, scope, options.deadline);
    if (built.canonical === undefined) {
      problems.push(
        undeterminedProblem(
          null,
          `policy reference (the TEMP privilege on the database and writing are needed; for a replica — a reference on the primary: ${referenceHint})`,
          built.error,
        ),
      );
    }
    canonical = built.canonical;
    if (other === undefined) {
      lease.broken ??= built.broken;
    } else {
      other.release(built.broken);
    }
  }
  await step('catalog', () => catalogProblems(session, scope, canonical));
  if (lease.broken !== undefined) {
    return { problems, broken: lease.broken, state: start };
  }
  await step('functions with owner rights and user mappings', () => ownerRightsProblems(session, scope));
  if (!options.single) {
    try {
      if ((await sessionState(session)).pid !== start.pid) {
        problems.push(undeterminedProblem(null, 'session', otherBackend));
      }
    } catch (error) {
      problems.push(undeterminedProblem(null, 'session state', error));
    }
  }
  return { problems, broken: lease.broken, state: start };
}
