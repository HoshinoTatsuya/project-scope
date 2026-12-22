import { is, SQL, Subquery, View } from 'drizzle-orm';
import { toCamelCase, toSnakeCase } from 'drizzle-orm/casing';
import {
  getMaterializedViewConfig,
  getTableConfig,
  getViewConfig,
  PgColumn,
  PgMaterializedView,
  PgTable,
  PgView,
} from 'drizzle-orm/pg-core';

import { SQL_NAME_PATTERN } from '../constants/sql-name-pattern.constant';
import type { ProjectScope } from '../types/project-scope.type';
import type { SchemaScopeOptions } from '../types/schema-scope-options.type';
import type { SchemaScopeReport } from '../types/schema-scope-report.type';
import { allowanceEntries } from './allowance-entries';
import { allowanceProblems } from './allowance-problems';
import { columnSqlName } from './column-sql-name';
import { databaseCasingExists } from './database-casing-exists';
import { fromClauseNames } from './from-clause-names';
import { schemaQueryText } from './schema-query-text';
import { sqlObjectName } from './sql-object-name';

/**
 * The tables and views of the drizzle schema against the scope list:
 * - each table with the scope column (by the NAME IN THE DATABASE — taking into account the `casing`
 *   of the drizzle database, not by the field key) must be in the list — otherwise a new
 *   table silently falls out of the protection; each listed table must be in the schema with this
 *   column, otherwise the list is stale;
 * - a materialized view over scope data is a violation: it has
 *   no RLS, and REFRESH stores the rows visible to whoever refreshed it, for everyone;
 * - a view over scope data without `.with({ securityInvoker: true })` is a
 *   violation: the policies would be applied to its owner. "Over scope data" means
 *   the scope column in the selection OR the view query reads a scope table
 *   (or a view over it): `SELECT count(*) FROM items` does not output the column,
 *   but aggregates the rows of all scopes — as in the migration gate.
 *   The query is read by drizzle objects (tables, subqueries,
 *   views, an alias by the name of its table), by the `sql` text (names of scope tables) and by the names
 *   drizzle puts after `FROM` and `JOIN` (`sql.identifier`, a joined table in 0.45). A view
 *   `.existing()` describes an object outside the drizzle migrations — its parameters
 *   are checked by `assertScopeReady` over the catalog;
 * - a view from `notScoped` (with a reason) is not judged — as in the migration gate;
 *   a reason shorter than the threshold (by visible characters) and an entry that the schema did not
 *   need are violations, as there too (the coverage merges both reports);
 * - a field without an explicit name that becomes the scope column only with the
 *   `casing` of the database, when `casing` is not passed, is a violation: "I do not know which name
 *   goes into SQL" is not "there is no column". drizzle-orm 1.0 has no database casing (the table
 *   definition names the column, `columnSqlName`): there the name is known, and a passed `casing`
 *   is a refusal, since it would describe a conversion that 1.0 does not make.
 *
 * `schema` is the export of a schema module (an object) or an array of them. drizzle `is` and
 * `getTableConfig` recognise tables of another copy of drizzle-orm too.
 */
export function schemaScopeViolations(
  scope: ProjectScope,
  schema: unknown,
  options: SchemaScopeOptions = {},
): SchemaScopeReport {
  const databaseCasing = databaseCasingExists();
  if (options.casing !== undefined && !['snake_case', 'camelCase'].includes(options.casing)) {
    throw new Error(
      `schemaScopeViolations: casing '${String(options.casing)}' is unknown: 'snake_case' or 'camelCase', the value of the drizzle database option`,
    );
  }
  if (options.casing !== undefined && !databaseCasing) {
    throw new Error(
      `schemaScopeViolations: casing '${options.casing}' is a database option of drizzle-orm 0.45; drizzle-orm 1.0 names the columns in the table definition (snakeCase.table, camelCase.table) and the gate reads that name: remove casing`,
    );
  }
  const ambiguous = new Set<string>();
  const columnNames = (columns: readonly unknown[]): string[] =>
    columns
      .filter((column): column is PgColumn => is(column, PgColumn))
      .map((column) => {
        const name = columnSqlName(column, options.casing);
        // A field without an explicit name that would become the scope column with the database casing:
        // which name goes into SQL is decided by casing, which was not passed to the gate.
        if (
          databaseCasing &&
          options.casing === undefined &&
          column.keyAsName &&
          name !== scope.column &&
          (toSnakeCase(name) === scope.column || toCamelCase(name) === scope.column)
        ) {
          ambiguous.add(name);
        }
        return name;
      });
  const qualified = (schemaName: string | undefined, name: string): string =>
    schemaName === undefined || schemaName === 'public' ? name : `${schemaName}.${name}`;
  const modules = Array.isArray(schema) ? schema : [schema];
  const seen = new Set<unknown>();
  const tables = new Map<string, boolean>();
  const views: unknown[] = [];
  const derived: string[] = [];
  const usedNotScoped = new Set<string>();
  const notScoped = allowanceEntries('notScoped', options.notScoped);
  for (const module of modules) {
    if (typeof module !== 'object' || module === null) {
      throw new Error(
        'schemaScopeViolations: schema must be the exports object of a schema module or an array of them',
      );
    }
    for (const value of Object.values(module)) {
      if (seen.has(value)) {
        continue;
      }
      seen.add(value);
      if (is(value, PgTable)) {
        const config = getTableConfig(value);
        tables.set(qualified(config.schema, config.name), columnNames(config.columns).includes(scope.column));
      } else if (is(value, PgMaterializedView) || is(value, PgView)) {
        // Views come after tables: the query is judged by the tables of the whole schema.
        views.push(value);
      }
    }
  }
  const viewConfig = (view: unknown) =>
    is(view, PgMaterializedView) ? getMaterializedViewConfig(view) : getViewConfig(view as PgView);
  const viewsByName = new Map(
    views.map((view) => {
      const config = viewConfig(view);
      return [qualified(config.schema, config.name), view] as const;
    }),
  );
  const isScopeTable = (name: string): boolean => tables.get(name) === true || scope.tables.includes(name);
  const anyName = new RegExp(SQL_NAME_PATTERN.qualified, 'g');
  /** The scope table that the view query reads (or null). */
  const reads = new Map<unknown, string | null>();
  const scopeTableRead = (node: unknown, depth = 0): string | null => {
    if (node === null || node === undefined || depth > 64) {
      return null;
    }
    if (is(node, PgTable)) {
      const config = getTableConfig(node);
      // An alias reports itself as the table name; the name in the database is under the same symbol in both lines.
      const original = (node as unknown as Record<symbol, unknown>)[Symbol.for('drizzle:OriginalName')];
      const name = qualified(config.schema, typeof original === 'string' ? original : config.name);
      return isScopeTable(name) ? name : null;
    }
    if (is(node, SQL.Aliased)) {
      return scopeTableRead(node.sql, depth + 1);
    }
    if (is(node, SQL)) {
      // A scope table or a schema view over it — by name; then the drizzle objects.
      const written = (schemaQueryText(node, false).match(anyName) ?? []).map(sqlObjectName);
      for (const name of [...written, ...fromClauseNames(schemaQueryText(node, true))]) {
        const found = isScopeTable(name) ? name : scopeTableRead(viewsByName.get(name), depth + 1);
        if (found !== null) {
          return found;
        }
      }
      for (const chunk of node.queryChunks) {
        const found = scopeTableRead(chunk, depth + 1);
        if (found !== null) {
          return found;
        }
      }
      return null;
    }
    if (is(node, Subquery)) {
      return scopeTableRead((node as unknown as { _: { sql: unknown } })._.sql, depth + 1);
    }
    if (is(node, View)) {
      // A view over a view: reads the same as the inner one.
      if (!reads.has(node)) {
        reads.set(node, null);
        reads.set(node, scopeTableRead(viewConfig(node).query, depth + 1));
      }
      return reads.get(node) ?? null;
    }
    return null;
  };
  for (const view of views) {
    const config = viewConfig(view);
    const name = qualified(config.schema, config.name);
    const materialized = is(view, PgMaterializedView);
    const existing = !materialized && (config as { isExisting?: boolean }).isExisting === true;
    const invoker =
      !materialized && (config as { with?: { securityInvoker?: boolean } }).with?.securityInvoker === true;
    if (Object.hasOwn(notScoped.entries, name)) {
      usedNotScoped.add(name);
      continue;
    }
    if (existing || invoker) {
      continue;
    }
    const withColumn = columnNames(Object.values(config.selectedFields)).includes(scope.column);
    const read = withColumn ? null : scopeTableRead(view);
    if (!withColumn && read === null) {
      continue;
    }
    const over = withColumn
      ? `with the column ${scope.column}`
      : `over the scope table ${read} (its query reads it)`;
    derived.push(
      materialized
        ? `schema: the materialized view ${name} ${over} — it has no RLS, REFRESH carries the rows out to everyone`
        : `schema: the view ${name} ${over} without .with({ securityInvoker: true }) — the policies would be applied to its owner`,
    );
  }
  const scopedTables = [...tables].filter(([, scoped]) => scoped).map(([name]) => name);
  // Allowances — as in the migration gate: the reason is not shorter than the threshold, an extra entry is a violation.
  const allowances = allowanceProblems('notScoped', notScoped.entries, usedNotScoped);
  const violations = [
    ...scopedTables
      .filter((table) => !scope.tables.includes(table))
      .map(
        (table) =>
          `schema: ${table} with the column ${scope.column} is not in the scope list — the protection does not cover it`,
      ),
    ...scope.tables
      .filter((table) => tables.get(table) !== true)
      .map((table) =>
        tables.has(table)
          ? `schema: ${table} is in the scope list, but it has no column ${scope.column}`
          : `schema: ${table} is in the scope list, but it is not in the schema`,
      ),
    ...derived.sort(),
    ...[...ambiguous]
      .sort()
      .map(
        (field) =>
          `schema: the field ${field} without an explicit name becomes the column ${scope.column} in the database only with the drizzle database casing; pass casing to the gate (or set the column name explicitly)`,
      ),
    ...notScoped.problems,
    ...allowances.reasons,
    ...allowances.unused,
  ];
  return {
    violations,
    tables: [...tables.keys()].sort(),
    scopedTables: scopedTables.sort(),
    usedNotScoped: [...usedNotScoped].sort(),
  };
}
