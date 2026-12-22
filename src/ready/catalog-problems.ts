import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import { splitTableName } from '../scope/split-table-name';
import type { CanonicalPolicy } from '../types/canonical-policy.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import type { ScopeProblem } from '../types/scope-problem.type';
import { foreignKeyFacts } from './foreign-key-facts';
import { isSecurityInvoker } from './is-security-invoker';
import { policyFacts } from './policy-facts';
import { protectedRelationProblems } from './protected-relation-problems';
import { ruleFacts } from './rule-facts';
import { scopeRelations } from './scope-relations';
import { sharedCascadeFacts } from './shared-cascade-facts';

/**
 * Isolation depends on ALL relations and links with the scope data, not on the
 * list: one pass over the catalog is judged (`scopeRelations`).
 * - a listed table, its partition and child — protection (`protectedRelationProblems`);
 * - a table with the scope column outside the list — `unlisted-table`;
 * - a materialized view over scope data — `materialized-view`;
 * - a view without `security_invoker` — `view-not-invoker`;
 * - a foreign key to a protected table without a pair of scope columns, or a cascade from
 *   a shared table that the session role can change — `foreign-key-across-scopes`;
 * - an accessible inheritance ancestor without the scope column — `inheritance-ancestor`;
 * - a rule on scope data — `rewrite-rule`.
 * Relations outside the protection, and partitions of a listed table, are not judged only if it is PROVEN that they are inaccessible:
 * no role the session can switch to has any privilege on the
 * table or its columns. A view without `security_invoker` is allowed if
 * its owner is the session role itself: then it passes that role's own policies.
 */
export async function catalogProblems(
  session: ScopeCatalogSession,
  scope: ProjectScope,
  canonical: CanonicalPolicy | undefined,
): Promise<ScopeProblem[]> {
  const relations = await scopeRelations(session, scope);
  const problems: ScopeProblem[] = [];
  for (const table of scope.tables) {
    if (!relations.some((relation) => relation.listed === table)) {
      const { schema, name } = splitTableName(table);
      problems.push({
        code: SCOPE_PROBLEM.tableMissing,
        table,
        detail: `there is no table ${schema}.${name}`,
      });
    }
  }
  const guarded = relations.filter((relation) => relation.listed !== null || relation.root !== null);
  const policies = await policyFacts(
    session,
    guarded.map((relation) => relation.oid),
  );
  for (const relation of relations) {
    const label =
      relation.listed ?? (relation.root === null ? relation.display : `${relation.root}/${relation.display}`);
    if (relation.listed !== null || relation.root !== null) {
      if (relation.listed === null && relation.accessible === false) {
        // A partition nobody of the session may touch directly: its rows are reached under the policy of its parent.
        continue;
      }
      problems.push(
        ...protectedRelationProblems(
          scope,
          label,
          relation,
          policies.filter((policy) => policy.relation === relation.oid),
          canonical,
        ),
      );
      continue;
    }
    if (relation.accessible !== true) {
      continue;
    }
    if (relation.ancestor === true && relation.column_type === null) {
      problems.push({
        code: SCOPE_PROBLEM.inheritanceAncestor,
        table: label,
        detail:
          'an inheritance ancestor of a scope table without the scope column: a query to it reads and changes the rows of the children of all scopes, TRUNCATE erases them — revoke the privileges (REVOKE ALL) or remove the inheritance (NO INHERIT)',
      });
    } else if (relation.kind === 'm') {
      problems.push({
        code: SCOPE_PROBLEM.materializedView,
        table: label,
        detail:
          'a materialized view over scope data: it has no RLS, REFRESH stores the rows visible to whoever refreshed it, and everyone sees them',
      });
    } else if (relation.kind === 'v') {
      // A view of the session role passes that role's own policies (FORCE and the roles are checked above).
      if (!isSecurityInvoker(relation.invoker) && relation.session_owned !== true) {
        problems.push({
          code: SCOPE_PROBLEM.viewNotInvoker,
          table: label,
          detail:
            'a view over scope data without security_invoker = true, the owner is not the session role: the policies are applied to its owner, not to the caller',
        });
      }
    } else {
      problems.push({
        code: SCOPE_PROBLEM.unlistedTable,
        table: label,
        detail: `the column ${scope.column} exists, but the table is not in the scope list (and it is not a partition or a child of a listed table): its rows are not isolated`,
      });
    }
  }
  for (const key of await foreignKeyFacts(
    session,
    scope.column,
    guarded.map((relation) => relation.oid),
  )) {
    if (key.paired !== true) {
      problems.push({
        code: SCOPE_PROBLEM.foreignKeyAcrossScopes,
        table: key.child,
        detail:
          `the foreign key ${key.name} → ${key.parent} without a pair of ${scope.column} columns: the key check and cascades go past RLS ` +
          `(another scope changes and deletes rows, an insert answers whether another scope's row exists) — key (${scope.column}, …) REFERENCES (${scope.column}, …)`,
      });
    } else if (key.moved !== null) {
      problems.push({
        code: SCOPE_PROBLEM.foreignKeyAcrossScopes,
        table: key.child,
        detail:
          `the foreign key ${key.name} → ${key.parent} with ${key.moved} changes ${scope.column} itself: the server does not apply WITH CHECK to a cascade, ` +
          `and the rows go to the scope of the column default or to none — name the other columns: ON DELETE SET … (parent_id)`,
      });
    }
  }
  for (const key of await sharedCascadeFacts(
    session,
    guarded.map((relation) => relation.oid),
  )) {
    problems.push({
      code: SCOPE_PROBLEM.foreignKeyAcrossScopes,
      table: key.child,
      detail:
        `the foreign key ${key.name}: a cascade ${key.chain} from ${key.parent}, which is shared, and the session role has ${key.actions.join(', ')} on it: ` +
        'changing a shared row from the work of one scope changes the rows of all — change the shared table with the cross-scope access role (REVOKE from the application role) or remove the cascade',
    });
  }
  for (const rule of await ruleFacts(
    session,
    relations.map((relation) => relation.oid),
  )) {
    problems.push({
      code: SCOPE_PROBLEM.rewriteRule,
      table: rule.relation,
      detail: `the rule ${rule.name} concerns scope data: its action runs with the rights of the rule table owner — replace it with a trigger`,
    });
  }
  return problems;
}
