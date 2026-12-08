import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import type { ScopeProblem } from '../types/scope-problem.type';
import { ownerRightsFacts } from './owner-rights-facts';

/**
 * Paths past the scope policies that are not in the tables: functions with owner
 * rights, the scope parameter in a function definition, LEAKPROOF, user mappings
 * of foreign servers (`ownerRightsFacts`).
 */
export async function ownerRightsProblems(
  session: ScopeCatalogSession,
  scope: ProjectScope,
): Promise<ScopeProblem[]> {
  const problems: ScopeProblem[] = [];
  for (const facts of await ownerRightsFacts(session, scope)) {
    const add = (code: ScopeProblem['code'], detail: string): void => {
      problems.push({ code, table: null, detail });
    };
    if (facts.kind === 'mapping') {
      add(
        SCOPE_PROBLEM.userMapping,
        `the user mapping ${facts.owner} on the foreign server ${facts.name}: the foreign tables of this server read data under the mapping role, not under the session policies (DROP USER MAPPING or a mapping only for the cross-scope access role)`,
      );
      continue;
    }
    const reached = `the function ${facts.name} (the session reaches it: ${facts.paths.join(', ')})`;
    if (facts.definer) {
      add(
        SCOPE_PROBLEM.securityDefiner,
        `${reached} is SECURITY DEFINER, the owner "${facts.owner}" bypasses the scope policies (a superuser, BYPASSRLS, a member of such a role or of the cross-scope access role): the body sees and changes the rows of all scopes — make a role without RLS bypass the owner or revoke EXECUTE`,
      );
    }
    if (facts.sets_scope) {
      add(
        SCOPE_PROBLEM.routineSetsScope,
        `${reached} sets ${scope.setting} or ${scope.reasonSetting} in its definition (SET …): inside it queries see another scope, and the context check at the end of the work does not see this`,
      );
    }
    if (facts.leakproof) {
      add(
        SCOPE_PROBLEM.leakproofFunction,
        `${reached} is declared LEAKPROOF: the planner evaluates its condition before the policies, on the rows of all scopes, and an error or a notice carries other scopes' values out`,
      );
    }
  }
  return problems;
}
