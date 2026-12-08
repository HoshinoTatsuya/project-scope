import type { CanonicalPolicy } from '../types/canonical-policy.type';
import type { CatalogCheckResult } from '../types/catalog-check-result.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { ReferenceSource } from '../types/reference-source.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import type { ScopeProblem } from '../types/scope-problem.type';
import type { SessionState } from '../types/session-state.type';
import { canonicalPolicy } from './canonical-policy';
import { catalogProblems } from './catalog-problems';
import { ownerRightsProblems } from './owner-rights-problems';
import { roleProblems } from './role-problems';
import { sessionState } from './session-state';
import { undeterminedProblem } from './undetermined-problem';

/**
 * The check on ONE session — the single implementation behind both front doors
 * (`assertScopeReady` over a pool, `checkScopeCatalog` over any driver):
 * 1. the session preconditions: two statements on the same backend (`pg_backend_pid()`), each its own
 *    transaction (`now()` differs between them; inside a transaction it does not). Otherwise nothing
 *    else runs: a ROLLBACK of the reference would end the caller's transaction, and the role check
 *    would judge settings of a transaction as session ones;
 * 2. the session roles outside a transaction, the policy reference (on `reference` when given), the
 *    pass over the catalog, the code with owner rights and the user mappings. Each step that did not
 *    run is `undetermined`, the other steps still go;
 * 3. the backend at the end is the one of the start.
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
): Promise<CatalogCheckResult> {
  let start: SessionState;
  let next: SessionState;
  try {
    start = await sessionState(session);
    next = await sessionState(session);
  } catch (error) {
    return { problems: [undeterminedProblem(null, 'session state', error)], broken: undefined, state: null };
  }
  if (next.pid !== start.pid) {
    return {
      problems: [
        undeterminedProblem(
          null,
          'session',
          new Error(
            'the queries ran on different server sessions (a pool or a transaction-mode pooler): pass one connection',
          ),
        ),
      ],
      broken: undefined,
      state: start,
    };
  }
  if (next.at === start.at) {
    return {
      problems: [
        undeterminedProblem(
          null,
          'session',
          new Error(
            'the session is inside a transaction: the check must run in autocommit (it judges settings outside a transaction and rolls back its own reference)',
          ),
        ),
      ],
      broken: undefined,
      state: start,
    };
  }
  const problems: ScopeProblem[] = [];
  let broken: Error | undefined;
  try {
    problems.push(...(await roleProblems(session, scope)));
  } catch (error) {
    problems.push(undeterminedProblem(null, 'role and session', error));
  }
  let canonical: CanonicalPolicy | undefined;
  let lease: Awaited<ReturnType<ReferenceSource['open']>> | undefined;
  let referenceSession: ScopeCatalogSession | undefined = session;
  if (reference !== undefined) {
    try {
      lease = await reference.open();
      referenceSession = lease.session;
    } catch (error) {
      referenceSession = undefined;
      problems.push(undeterminedProblem(null, `${reference.label} connection`, error));
    }
  }
  if (referenceSession !== undefined) {
    const built = await canonicalPolicy(referenceSession, scope);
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
    if (lease === undefined) {
      broken = built.broken;
    } else {
      lease.release(built.broken);
    }
  }
  if (broken !== undefined) {
    problems.push(undeterminedProblem(null, 'catalog', broken));
    return { problems, broken, state: start };
  }
  try {
    problems.push(...(await catalogProblems(session, scope, canonical)));
  } catch (error) {
    problems.push(undeterminedProblem(null, 'catalog', error));
  }
  try {
    problems.push(...(await ownerRightsProblems(session, scope)));
  } catch (error) {
    problems.push(undeterminedProblem(null, 'functions with owner rights and user mappings', error));
  }
  try {
    const end = await sessionState(session);
    if (end.pid !== start.pid) {
      problems.push(
        undeterminedProblem(
          null,
          'session',
          new Error(
            'the queries ran on different server sessions (a pool or a transaction-mode pooler): pass one connection',
          ),
        ),
      );
    }
  } catch (error) {
    problems.push(undeterminedProblem(null, 'session state', error));
  }
  return { problems, broken, state: start };
}
