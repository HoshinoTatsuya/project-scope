import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import type { ScopeProblem } from '../types/scope-problem.type';
import { definerAdvice } from './definer-advice';
import { definerCauseText } from './definer-cause-text';
import { ownerRightsFacts } from './owner-rights-facts';
import { scopeRelations } from './scope-relations';

/**
 * Paths past the scope policies that are not in the tables: functions with owner
 * rights, triggers inside foreign key actions, the scope parameter in a function definition, LEAKPROOF, user mappings
 * of foreign servers (`ownerRightsFacts`). Each text ends with what to do.
 */
export async function ownerRightsProblems(
  session: ScopeCatalogSession,
  scope: ProjectScope,
): Promise<ScopeProblem[]> {
  const problems: ScopeProblem[] = [];
  for (const facts of await ownerRightsFacts(session, scope, await scopeRelations(session, scope))) {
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
    if (facts.definer !== null) {
      add(
        SCOPE_PROBLEM.securityDefiner,
        `${reached} is SECURITY DEFINER, ${definerCauseText(facts.definer)} — ${definerAdvice(facts)}`,
      );
    }
    if (facts.cascade !== null) {
      add(
        SCOPE_PROBLEM.triggerInCascade,
        `the trigger function ${facts.name}: a foreign key action runs it (${facts.cascade.chain}), as the table owner and with FORCE off; ${definerCauseText(facts.cascade.cause)}. Where the session role owns the table, the plan cached there also serves its later direct statements on the same connection — make it an AFTER trigger (since Postgres 18 such a trigger runs as the table owner after a foreign key action too: the owner must not bypass RLS), or take the scope data out of its body`,
      );
    }
    if (facts.sets_scope) {
      add(
        SCOPE_PROBLEM.routineSetsScope,
        `${reached} sets ${scope.setting} or ${scope.reasonSetting} in its definition (SET …): inside it queries see another scope, and the context check at the end of the work does not see this — ALTER ROUTINE … RESET ${scope.setting}`,
      );
    }
    if (facts.leakproof) {
      add(
        SCOPE_PROBLEM.leakproofFunction,
        `${reached} is declared LEAKPROOF: the planner evaluates its condition before the policies, on the rows of all scopes, and an error or a notice carries other scopes' values out — ALTER FUNCTION … NOT LEAKPROOF`,
      );
    }
  }
  return problems;
}
