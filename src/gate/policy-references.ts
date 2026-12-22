import { maintenancePredicateSql } from '../scope/maintenance-predicate-sql';
import { scopePredicateSql } from '../scope/scope-predicate-sql';
import type { ProjectScope } from '../types/project-scope.type';
import { barePredicate } from './bare-predicate';

/**
 * The texts that are the same policy condition: the one the package builds, and the one the server prints for it
 * (`pg_get_expr`: pg_dump, `drizzle-kit pull`), each with the column quoted or bare. The printed form is one template
 * per kind of the column type; that the server prints exactly it is checked by `gate-server-oracle.db.spec.ts`.
 */
export function policyReferences(scope: ProjectScope): {
  readonly isolation: ReadonlySet<string>;
  readonly maintenance: ReadonlySet<string>;
} {
  const value = `NULLIF(current_setting('${scope.setting}'::text, true), ''::text)`;
  const quoted = `"${scope.column}"`;
  const printed = (column: string): string =>
    scope.columnType === 'text'
      ? `${column} = ${value}`
      : scope.columnType === 'varchar'
        ? `(${column})::text = ((${value})::character varying)::text`
        : `${column} = (${value})::${scope.columnType}`;
  // Bare, these words are not a column: the server reads a function or a constant, or refuses the text.
  const isKeyword =
    /^(?:user|(?:current|session|system)_(?:user|role)|current_(?:catalog|schema|date|time|timestamp)|local(?:time|timestamp)|null|true|false|default)$/.test(
      scope.column,
    );
  const columns = /^[a-z_][a-z0-9_$]*$/.test(scope.column) && !isKeyword ? [quoted, scope.column] : [quoted];
  return {
    isolation: new Set(
      columns.flatMap((column) => [
        barePredicate(scopePredicateSql(scope).replace(quoted, column)),
        barePredicate(printed(column)),
      ]),
    ),
    maintenance: new Set([barePredicate(maintenancePredicateSql(scope)), barePredicate(`${value} IS NULL`)]),
  };
}
