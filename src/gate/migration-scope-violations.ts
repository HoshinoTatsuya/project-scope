import { ALL_DATA_ROLES } from '../constants/all-data-roles.constant';
import { MIGRATION_STATEMENT } from '../constants/migration-statement.constant';
import { SERVER_FILE_FUNCTIONS } from '../constants/server-file-functions.constant';
import { SERVER_FILE_ROLES } from '../constants/server-file-roles.constant';
import { SQL_NAME_PATTERN } from '../constants/sql-name-pattern.constant';
import type { DataChange } from '../types/data-change.type';
import type { DerivedRelation } from '../types/derived-relation.type';
import type { ForeignKeyDeclaration } from '../types/foreign-key-declaration.type';
import type { KeyDeclaration } from '../types/key-declaration.type';
import type { KnownForeignKey } from '../types/known-foreign-key.type';
import type { MigrationFile } from '../types/migration-file.type';
import type { MigrationScopeOptions } from '../types/migration-scope-options.type';
import type { MigrationScopeReport } from '../types/migration-scope-report.type';
import type { PolicyForm } from '../types/policy-form.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { RoutineFacts } from '../types/routine-facts.type';
import type { ScopeTableState } from '../types/scope-table-state.type';
import type { SqlStatement } from '../types/sql-statement.type';
import type { TriggerDeclaration } from '../types/trigger-declaration.type';
import { addedColumn } from './added-column';
import { allowanceEntries } from './allowance-entries';
import { allowanceProblems } from './allowance-problems';
import { barePredicate } from './bare-predicate';
import { definerViolations } from './definer-violations';
import { explainedStatement } from './explained-statement';
import { foreignKeyDeclaration } from './foreign-key-declaration';
import { fromClauseNames } from './from-clause-names';
import { generatedConstraintName } from './generated-constraint-name';
import { keyDeclarations } from './key-declarations';
import { knownRows } from './known-rows';
import { matchingOverloads } from './matching-overloads';
import { movedName } from './moved-name';
import { nameParts } from './name-parts';
import { parenthesizedBody } from './parenthesized-body';
import { policyForm } from './policy-form';
import { policyReferences } from './policy-references';
import { reach } from './reach';
import { referencedNames } from './referenced-names';
import { relationPositions } from './relation-positions';
import { renameInExpression } from './rename-in-expression';
import { routineFacts } from './routine-facts';
import { routineReach } from './routine-reach';
import { sameArguments } from './same-arguments';
import { sameColumnsKey } from './same-columns-key';
import { searchPathMovesNames } from './search-path-moves-names';
import { searchPathSchemas } from './search-path-schemas';
import { silentReads } from './silent-reads';
import { splitSqlStatements } from './split-sql-statements';
import { splitTopLevelCommas } from './split-top-level-commas';
import { sqlObjectName } from './sql-object-name';
import { uncheckedKeys } from './unchecked-keys';
import { viewIsInvoker } from './view-is-invoker';
import { viewSources } from './view-sources';
import { withPathSchemas } from './with-path-schemas';
import { wrappedKeyStatements } from './wrapped-key-statements';

/**
 * The migrations in the order of application, with the state of each table: whether it has the scope
 * column, whether RLS, FORCE and the isolation policy are enabled. The violations:
 * - a migration in which a table GOT the scope column (CREATE TABLE with it,
 *   ADD COLUMN, RENAME COLUMN, a partition or a child of a scope table) does not
 *   enable all three by its end — except the `adoptedLater` tables;
 * - a protection that was complete is removed (DISABLE, NO FORCE, DROP POLICY without a new one);
 * - the scope policy, as the history leaves it, is not the one the package builds: the whole text is compared, with the
 *   form the server prints (pg_dump, drizzle-kit pull) accepted too. A policy replaced later is not judged: applied
 *   migrations cannot be edited;
 * - a CREATE TABLE (and SELECT … INTO) whose columns the parser did not understand — without
 *   a `notScoped` entry;
 * - by the end of the history: a listed table is not protected, a table with the scope column is outside
 *   the list; a foreign permissive policy is left on a scope table (or the
 *   cross-scope access policy is of the wrong form); a materialized view
 *   over scope data or a view without `security_invoker`; a rule on
 *   scope data; a foreign key to a scope table without a pair of scope columns;
 *   extra or unexplained allowances;
 * - a data change of a forced scope table in a migration, or a statement that keeps what it read there (`silentReads`),
 *   without a `dataMigrations` entry: run by a role subject to the policies and without a
 *   scope context, it changes or reads zero rows and reports no error;
 * - a foreign key the server checks against the rows of a forced scope table that may have some (`uncheckedKeys`),
 *   without a `dataMigrations` entry: the check sees no rows, and the key is marked valid whatever they hold;
 *   a SECURITY DEFINER routine that touches scope data. What touches it is decided here, by the final tables: a view,
 *   a rule or a routine may be older than the scope column of its table;
 * - right away: a GRANT of the cross-scope access role or of a built-in role of access to server
 *   files, BYPASSRLS/SUPERUSER of a role,
 *   and what the parser certainly reads differently from the server: the elements of
 *   `CREATE SCHEMA`, ROLLBACK, a change of `standard_conforming_strings`, UESCAPE;
 * - a statement about a table, a view, a policy, a rule, a routine or a schema that no pattern has read: "did not
 *   parse" is not "nothing to judge".
 *
 * The gate reads TEXT — it is a line of defence against mistakes, not against intent: the bodies of
 * `DO $$…$$` and dynamic SQL are not read, except for a foreign key wrapped the way drizzle-kit used to
 * (`wrappedKeyStatements`) and for what they do to the rows a key is checked against. The state of the live database is judged by
 * `assertScopeReady` (a pass over the catalog).
 */
export function migrationScopeViolations(
  scope: ProjectScope,
  files: readonly MigrationFile[],
  options: MigrationScopeOptions = {},
): MigrationScopeReport {
  const violations: string[] = [];
  const states = new Map<string, ScopeTableState>();
  // Partition → parent: partitions of a scope table are protected, but they are not added to the scope list.
  const parentOf = new Map<string, string>();
  // The policies of tables by migrations: the form (null — not parsed) and the file where it became so.
  const policies = new Map<
    string,
    Map<string, { form: PolicyForm | null; file: string; altered: boolean }>
  >();
  // Child → ancestors (INHERITS, ALTER TABLE … INHERIT) with the file where the link appeared.
  const inheritsFrom = new Map<string, Map<string, string>>();
  const primaryKeys = new Map<string, readonly string[]>();
  // What a foreign key can rest on, by table and name: the primary keys, unique constraints and unique indexes.
  const uniqueKeys = new Map<string, KeyDeclaration & { table: string; name: string }>();
  const triggers = new Map<string, TriggerDeclaration>();
  // All views and rules, not only those over scope data: a table may get the scope column after them.
  const derived = new Map<string, DerivedRelation>();
  const rules = new Map<string, { table: string; name: string; file: string; names: readonly string[] }>();
  const foreignKeys = new Map<string, KnownForeignKey>();
  // Constraints that are not keys (CHECK, NOT NULL), by table and name: VALIDATE of one looks at the rows honestly.
  const otherConstraints = new Map<string, { table: string; name: string }>();
  // The routines of the migrations by name, one entry per overload.
  const routines = new Map<string, RoutineFacts[]>();
  const adopted = allowanceEntries('adoptedLater', options.adoptedLater);
  const adoptedLater = adopted.entries;
  const allowed = allowanceEntries('notScoped', options.notScoped);
  const notScoped = allowed.entries;
  const dataMigrations = options.dataMigrations ?? {};
  const usedAdopted = new Set<string>();
  const usedDataMigrations = new Set<string>();
  const usedNotScoped = new Set<string>();
  const references = policyReferences(scope);
  const isReference = (known: ReadonlySet<string>, form: PolicyForm): boolean =>
    [form.using, form.check].every((text) => text !== null && known.has(barePredicate(text)));
  /** An isolation policy of the form the package builds or the server prints for it; otherwise what is wrong. */
  const isolationProblems = (form: PolicyForm | null): string[] =>
    form === null
      ? ['the policy text is not parsed']
      : [
          ...(form.permissive ? [] : ['RESTRICTIVE']),
          ...(form.command === 'all' ? [] : [`FOR ${form.command.toUpperCase()}`]),
          ...(form.roles.length === 0 || (form.roles.length === 1 && form.roles[0] === 'public')
            ? []
            : [`TO ${form.roles.join(', ')}`]),
          ...(isReference(references.isolation, form)
            ? []
            : ['the expression is not the one the package builds (USING and WITH CHECK)']),
        ];
  const maintenanceOk = (form: PolicyForm | null): boolean =>
    form !== null &&
    scope.maintenanceRole !== null &&
    form.permissive &&
    form.command === 'all' &&
    form.roles.length === 1 &&
    form.roles[0] === scope.maintenanceRole &&
    isReference(references.maintenance, form);
  const anyName = new RegExp(SQL_NAME_PATTERN.qualified, 'g');
  const forbiddenRoles = new Set([
    ...(scope.maintenanceRole === null ? [] : [scope.maintenanceRole]),
    ...SERVER_FILE_ROLES,
    ...ALL_DATA_ROLES,
  ]);
  const fresh = (scoped: boolean): ScopeTableState => ({
    scoped,
    rls: false,
    force: false,
    policy: false,
    protectedOnce: false,
    foreign: false,
    assumed: false,
  });
  const stateOf = (table: string): ScopeTableState => {
    const existing = states.get(table);
    if (existing !== undefined) {
      return existing;
    }
    const created = fresh(false);
    states.set(table, created);
    return created;
  };
  const isScoped = (table: string): boolean => states.get(table)?.scoped ?? scope.tables.includes(table);
  /** Among the names there is a scope table or a view over its data (as of now; final after the last file). */
  const touchesScope = (names: readonly string[], seen: Set<string> = new Set()): boolean =>
    names.some((name) => {
      if (isScoped(name)) {
        return true;
      }
      const relation = seen.has(name) ? undefined : derived.get(name);
      return relation !== undefined && touchesScope(relation.names, seen.add(name));
    });
  /** The partitions of a table and its INHERITS children. */
  const descendantsOf = (table: string): { partitions: string[]; children: string[] } => ({
    partitions: [...parentOf].filter(([, parent]) => parent === table).map(([partition]) => partition),
    children: [...inheritsFrom].filter(([, parents]) => parents.has(table)).map(([child]) => child),
  });
  const keyOf = (table: string, name: string): string => `${table}\u0000${name}`;
  /** The table itself and the partitioned tables above it, from the nearest: a key of theirs is its own too. */
  const withParents = (table: string): string[] =>
    reach(table, (name) => {
      const parent = parentOf.get(name);
      return parent === undefined ? [] : [parent];
    });
  /** The table with its partitions and children, of any depth. */
  const family = (table: string): string[] =>
    reach(table, (name) => {
      const { partitions, children } = descendantsOf(name);
      return [...partitions, ...children];
    });
  /** What the migration at hand has made certain about the rows. */
  const rows = knownRows({ descendantsOf, sourcesOf: (relation) => derived.get(relation)?.sources ?? [] });
  /**
   * A rename or a schema move: everything the gate knows about the relation follows
   * it — both as a key (the state, the policies, the parent of a partition, a view) and
   * as a value (the parent of partitions and children, the target of foreign keys).
   */
  const renameRelation = (from: string, to: string): void => {
    const state = states.get(from);
    if (state !== undefined) {
      states.delete(from);
      states.set(to, state);
    }
    for (const map of [policies, inheritsFrom, parentOf, derived] as Map<string, unknown>[]) {
      const moved = map.get(from);
      if (moved !== undefined) {
        map.delete(from);
        map.set(to, moved);
      }
    }
    for (const parents of inheritsFrom.values()) {
      const file = parents.get(from);
      if (file !== undefined) {
        parents.delete(from);
        parents.set(to, file);
      }
    }
    for (const [partition, parent] of parentOf) {
      if (parent === from) {
        parentOf.set(partition, to);
      }
    }
    const key = primaryKeys.get(from);
    if (key !== undefined) {
      primaryKeys.delete(from);
      primaryKeys.set(to, key);
    }
    rows.tableRenamed(from, to);
    for (const map of [uniqueKeys, triggers, otherConstraints] as Map<
      string,
      { table: string; name: string }
    >[]) {
      for (const [at, entry] of [...map].filter(([, { table }]) => table === from)) {
        map.delete(at);
        map.set(keyOf(to, entry.name), { ...entry, table: to });
      }
    }
    for (const [key, declaration] of [...foreignKeys]) {
      if (declaration.table === from || declaration.references === from) {
        foreignKeys.delete(key);
        const moved = {
          ...declaration,
          table: declaration.table === from ? to : declaration.table,
          references: declaration.references === from ? to : declaration.references,
        };
        foreignKeys.set(keyOf(moved.table, moved.name), moved);
      }
    }
    const follow = (names: readonly string[]): string[] => names.map((name) => (name === from ? to : name));
    for (const [key, rule] of [...rules]) {
      rules.delete(key);
      const table = rule.table === from ? to : rule.table;
      rules.set(keyOf(table, rule.name), { ...rule, table, names: follow(rule.names) });
    }
    // The server keeps a view bound to the relation; the text of a routine body may keep the old name: both count.
    for (const relation of derived.values()) {
      relation.names = follow(relation.names);
      relation.relations = follow(relation.relations);
      relation.sources = follow(relation.sources);
    }
    for (const routine of [...routines.values()].flat()) {
      if (routine.names.includes(from)) {
        routine.names = [...routine.names, to];
      }
    }
  };
  /**
   * Dropping a relation; the server drops the partitions of a partitioned table together with it, and with CASCADE
   * the views that read it. Without CASCADE it refuses while such a view exists: a view that seems to read the
   * relation reads another one. The foreign keys that reference it are gone in both cases. With CASCADE so are those
   * that reference the partitioned table it is a part of.
   */
  const dropRelation = (table: string, cascade: boolean, depth = 0): void => {
    const known = states.has(table) || derived.has(table);
    for (const partition of descendantsOf(table).partitions) {
      if (depth < 32) {
        dropRelation(partition, cascade, depth + 1);
      }
    }
    if (known && cascade && depth < 32) {
      for (const [view, relation] of [...derived]) {
        if (view !== table && relation.sources.includes(table)) {
          dropRelation(view, cascade, depth + 1);
        }
      }
    }
    rows.tableDropped(table);
    const above = cascade ? withParents(table) : [table];
    states.delete(table);
    parentOf.delete(table);
    policies.delete(table);
    inheritsFrom.delete(table);
    primaryKeys.delete(table);
    derived.delete(table);
    for (const [key, declaration] of [...foreignKeys]) {
      if (declaration.table === table || (known && above.includes(declaration.references))) {
        foreignKeys.delete(key);
      }
    }
    for (const map of [rules, uniqueKeys, triggers, otherConstraints] as Map<string, { table: string }>[]) {
      for (const [key] of [...map].filter(([, entry]) => entry.table === table)) {
        map.delete(key);
      }
    }
  };
  /** Returns where the key is kept; `checked`: the server takes it for valid, and the rows hold it. */
  const addForeignKey = (
    file: string,
    declaration: ForeignKeyDeclaration | null,
    checked: boolean,
  ): string | null => {
    if (declaration === null) {
      return null;
    }
    // A key without parent columns references the primary key as it is NOW: a later one does not change it.
    const referencedColumns =
      declaration.referencedColumns ?? primaryKeys.get(declaration.references) ?? null;
    const { table, columns } = declaration;
    const name =
      declaration.name ??
      generatedConstraintName(table, columns, 'fkey', (taken) => foreignKeys.has(keyOf(table, taken)));
    foreignKeys.set(keyOf(table, name), {
      ...declaration,
      name,
      referencedColumns,
      file,
      valid: checked,
      holds: checked,
    });
    return keyOf(table, name);
  };
  const addKey = (table: string, declaration: KeyDeclaration): void => {
    if (declaration.kind === 'primary') {
      primaryKeys.set(table, declaration.columns);
    }
    const name =
      declaration.name ??
      generatedConstraintName(
        table,
        declaration.columns,
        declaration.kind === 'primary' ? 'pkey' : 'key',
        (taken) => uniqueKeys.has(keyOf(table, taken)),
      );
    uniqueKeys.set(keyOf(table, name), { ...declaration, table, name });
  };
  /** The key and those of the partitions the server has tied to it: it drops and changes them together. */
  const withPartitionKeys = (key: string): string[] => {
    const own = foreignKeys.get(key);
    const tables =
      own === undefined ? [] : reach(own.table, (name) => descendantsOf(name).partitions).slice(1);
    return [
      key,
      ...[...foreignKeys]
        .filter(
          ([, other]) => own !== undefined && tables.includes(other.table) && sameColumnsKey(own, other),
        )
        .map(([id]) => id),
    ];
  };
  const dropForeignKey = (key: string): void => {
    for (const id of withPartitionKeys(key)) {
      const gone = foreignKeys.get(id);
      foreignKeys.delete(id);
      if (gone?.holds === true) {
        rows.keyDropped(gone);
      }
    }
  };
  /**
   * A dropped primary key, unique constraint or index takes with CASCADE the foreign keys that rest on it. Another one
   * over the same columns may be the one the server bound the key to: then the key stays known.
   */
  const dropKey = (key: string, cascade: boolean): void => {
    const gone = uniqueKeys.get(key);
    if (gone === undefined) {
      return;
    }
    uniqueKeys.delete(key);
    if (gone.kind === 'primary') {
      primaryKeys.delete(gone.table);
    }
    const same = (columns: readonly string[] | null): boolean =>
      columns !== null && [...columns].sort().join('\u0000') === [...gone.columns].sort().join('\u0000');
    if (
      !cascade ||
      [...uniqueKeys.values()].some((other) => other.table === gone.table && same(other.columns))
    ) {
      return;
    }
    for (const [name, declaration] of [...foreignKeys]) {
      if (declaration.references === gone.table && same(declaration.referencedColumns)) {
        dropForeignKey(name);
      }
    }
  };
  /** Whether the scope policy of a table is the right one now; what is wrong is reported at the end of the history. */
  const judgeIsolation = (table: string): void => {
    const own = policies.get(table)?.get(scope.policyName);
    if (own !== undefined || states.has(table)) {
      stateOf(table).policy = own !== undefined && isolationProblems(own.form).length === 0;
    }
  };
  const usesColumn = (key: ForeignKeyDeclaration, tables: readonly string[], column: string): boolean =>
    (tables.includes(key.table) && key.columns.includes(column)) ||
    (tables.includes(key.references) && key.referencedColumns?.includes(column) === true);
  /** Dropping a column takes away the primary key, the foreign keys and the policies that use it. */
  const dropColumn = (table: string, column: string, cascade: boolean): void => {
    if (primaryKeys.get(table)?.includes(column) === true) {
      primaryKeys.delete(table);
    }
    rows.rewritten(table, column);
    for (const [key, declaration] of [...foreignKeys]) {
      if (usesColumn(declaration, [table], column)) {
        foreignKeys.delete(key);
      }
    }
    for (const [name, { form }] of [...(policies.get(table) ?? [])]) {
      const expressions = `${form?.using ?? ''} ${form?.check ?? ''}`;
      if (renameInExpression(expressions, column, `${column}?`) !== expressions) {
        policies.get(table)?.delete(name);
        if (name === scope.policyName) {
          stateOf(table).policy = false;
        }
      }
    }
    for (const [key] of [...uniqueKeys].filter(
      ([, entry]) => entry.table === table && entry.columns.includes(column),
    )) {
      uniqueKeys.delete(key);
    }
    // A view over several relations may read the column of another one: it stays known.
    for (const [view, relation] of cascade ? [...derived] : []) {
      if (relation.sources.length === 1 && relation.sources[0] === table && relation.names.includes(column)) {
        dropRelation(view, true);
      }
    }
    if (column === scope.column) {
      stateOf(table).scoped = false;
      // An INHERITS child keeps a column of its own; whether it has one is not known, so it stays a scope table.
      for (const partition of descendantsOf(table).partitions) {
        dropColumn(partition, column, cascade);
      }
    }
  };
  /** The server binds keys and policies to the column: they follow the name, on the partitions and the children too. */
  const renameColumn = (table: string, from: string, to: string, depth = 0): void => {
    const follow = (columns: readonly string[]): string[] =>
      columns.map((column) => (column === from ? to : column));
    const key = primaryKeys.get(table);
    if (key !== undefined) {
      primaryKeys.set(table, follow(key));
    }
    rows.columnRenamed(table, from, to);
    for (const [name, declaration] of [...foreignKeys]) {
      foreignKeys.set(name, {
        ...declaration,
        columns: declaration.table === table ? follow(declaration.columns) : declaration.columns,
        referencedColumns:
          declaration.references === table && declaration.referencedColumns !== null
            ? follow(declaration.referencedColumns)
            : declaration.referencedColumns,
        cleared: declaration.table === table ? follow(declaration.cleared) : declaration.cleared,
      });
    }
    for (const [at, entry] of uniqueKeys) {
      if (entry.table === table) {
        uniqueKeys.set(at, { ...entry, columns: follow(entry.columns) });
      }
    }
    for (const policy of policies.get(table)?.values() ?? []) {
      const expression = (text: string | null): string | null =>
        text === null ? null : renameInExpression(text, from, to);
      if (policy.form !== null) {
        policy.form = {
          ...policy.form,
          using: expression(policy.form.using),
          check: expression(policy.form.check),
        };
      }
    }
    judgeIsolation(table);
    const { partitions, children } = descendantsOf(table);
    for (const descendant of depth < 32 ? [...partitions, ...children] : []) {
      renameColumn(descendant, from, to, depth + 1);
    }
  };
  /** `ALTER VIEW` and `ALTER TABLE` on a view: the name after the action. */
  const alterDerived = (name: string, action: string, withLiterals: string | undefined): string => {
    const relation = derived.get(name);
    const options = MIGRATION_STATEMENT.viewSetOptions.exec(action);
    const renamed = MIGRATION_STATEMENT.renameTable.exec(action);
    const moved = MIGRATION_STATEMENT.setSchema.exec(action);
    if (relation !== undefined && options !== null && /\bsecurity_invoker\b/i.test(options[2] ?? '')) {
      const values = MIGRATION_STATEMENT.viewSetOptions.exec(withLiterals ?? '')?.[2];
      relation.invoker = options[1]?.toUpperCase() === 'SET' && viewIsInvoker(values);
    }
    if (renamed === null && moved === null) {
      return name;
    }
    const to = movedName(name, {
      name: renamed === null ? undefined : sqlObjectName(renamed[1] ?? ''),
      schema: moved === null ? undefined : sqlObjectName(moved[1] ?? ''),
    });
    renameRelation(name, to);
    return to;
  };
  const wrongPolicy = (table: string): string => {
    const own = policies.get(table)?.get(scope.policyName);
    const problems = own === undefined ? [] : isolationProblems(own.form);
    return problems.length === 0 ? '' : ` of the right form (${problems.join('; ')})`;
  };
  const leakproof = (file: string, name: string, declaration: string): void => {
    if (!MIGRATION_STATEMENT.leakproof.test(declaration)) {
      return;
    }
    if (Object.hasOwn(notScoped, name)) {
      usedNotScoped.add(name);
      return;
    }
    violations.push(
      `${file}: ${name} is LEAKPROOF — the server may run it on the rows of all scopes before the policy filters them; remove the mark`,
    );
  };
  /** `SET app.project_id = …` with the parts quoted or bare. */
  const scopeSetting = new RegExp(
    `\\bSET ${scope.setting
      .split('.')
      .map((part) => `"?${part.replaceAll('$', '\\$')}"?`)
      .join(' ?\\. ?')} ?(?:=|TO\\b|FROM\\b)`,
    'i',
  );
  const inSchema = (name: string, schema: string): boolean =>
    schema === 'public' ? !name.includes('.') : name.startsWith(`${schema}.`);

  violations.push(
    ...adopted.problems,
    ...allowed.problems,
    ...allowanceProblems('adoptedLater', adoptedLater, null).reasons,
    ...allowanceProblems('notScoped', notScoped, null).reasons,
    ...allowanceProblems('dataMigrations', dataMigrations, null).reasons,
  );
  /** A scope table under ENABLE and FORCE at this point of the history: its rows follow the policies even for the owner. */
  const forcedScope = (name: string): boolean => {
    const state = states.get(name);
    return state?.scoped === true && state.rls && state.force;
  };
  /** The forced scope tables a relation is or reads through views, a materialized view included. */
  const forcedThrough = (name: string, seen: Set<string> = new Set()): string[] => {
    if (forcedScope(name)) {
      return [name];
    }
    const relation = seen.has(name) ? undefined : derived.get(name);
    seen.add(name);
    return relation?.relations.flatMap((other) => forcedThrough(other, seen)) ?? [];
  };
  /** What the body of a routine leads to: the routines it names and the functions of the triggers it fires. */
  const nextRoutines = (routine: Pick<RoutineFacts, 'names' | 'changes'>): string[] => [
    ...routine.names,
    ...[...triggers.values()]
      .filter(({ table, events }) =>
        routine.changes.some(
          ({ name, changedBy }) =>
            name === table && (changedBy === 'MERGE' || events.includes(changedBy ?? '')),
        ),
      )
      .map(({ routine: name }) => name),
  ];
  /** `TRUNCATE … CASCADE` erases the tables with a foreign key to the named one too. */
  const truncatesScope = (names: readonly string[], seen: Set<string> = new Set()): boolean =>
    names.some((name) => {
      if (isScoped(name)) {
        return true;
      }
      if (seen.has(name)) {
        return false;
      }
      seen.add(name);
      const referencing = [...foreignKeys.values()].filter((key) => key.references === name);
      return truncatesScope(
        [...referencing.map(({ table }) => table), ...descendantsOf(name).partitions],
        seen,
      );
    });
  const routineTouches = (routine: RoutineFacts): boolean =>
    touchesScope(routine.names) || truncatesScope(routine.truncated);
  /** The table and those whose foreign keys lead to it, directly or through others. */
  const referencing = (table: string): string[] =>
    reach(table, (name) => {
      const parents = withParents(name);
      return [...foreignKeys.values()]
        .filter(({ references: to }) => parents.includes(to))
        .flatMap((key) => reach(key.table, (each) => descendantsOf(each).partitions));
    });
  const changeRows = (relation: string, by: DataChange): void => {
    rows.changed(relation, by);
    if (by !== 'INSERT') {
      // `ON DELETE CASCADE` takes away rows that other tables reference.
      for (const table of referencing(relation)) {
        rows.referencedGone(table);
      }
    }
  };
  /** What a statement or a body does to the rows through the routines it calls and the triggers it fires. */
  const runRoutines = (
    routine: Pick<RoutineFacts, 'names' | 'changes'>,
    seen: Set<RoutineFacts> = new Set(),
  ): void => {
    for (const called of nextRoutines(routine).flatMap((name) => routines.get(name) ?? [])) {
      if (!seen.has(called)) {
        seen.add(called);
        runBody(called, seen);
      }
    }
  };
  const runBody = (routine: RoutineFacts, seen?: Set<RoutineFacts>): void => {
    if (routine.opaque || routine.bulk) {
      rows.forget();
    }
    for (const { name, changedBy } of routine.changes) {
      // Whether an INSERT of a body has ON CONFLICT DO UPDATE is not told apart.
      changeRows(name, changedBy === null || changedBy === 'INSERT' ? 'MERGE' : changedBy);
    }
    runRoutines(routine, seen);
  };
  /** The rows after a statement that is not about a table definition. */
  const runStatement = ({ text, masked }: SqlStatement): void => {
    const body = MIGRATION_STATEMENT.doBody.exec(text)?.[1];
    if (body !== undefined) {
      const block = `CREATE FUNCTION block() RETURNS void LANGUAGE plpgsql AS ${body}`;
      runBody(routineFacts({ text: block, masked: block }, 'block', block.indexOf('(') + 1, ''));
      return;
    }
    if (MIGRATION_STATEMENT.runPrepared.test(masked)) {
      rows.forget();
      return;
    }
    const truncated = MIGRATION_STATEMENT.truncate.exec(masked);
    if (truncated !== null) {
      for (const item of splitTopLevelCommas(truncated[1] ?? '')) {
        const table = sqlObjectName(item.replace(/^ONLY /i, '').replace(/ ?\*$/, ''));
        const tables = /^ONLY /i.test(item) ? [table] : family(table);
        for (const gone of truncated[2]?.toUpperCase() === 'CASCADE' ? tables.flatMap(referencing) : tables) {
          rows.referencedGone(gone);
          rows.emptied(gone);
        }
      }
      return;
    }
    if (!MIGRATION_STATEMENT.runsQuery.test(masked)) {
      return;
    }
    const replaces = /\bON CONFLICT\b.*\bDO UPDATE\b/i.test(masked);
    const copied = MIGRATION_STATEMENT.copyFrom.exec(masked)?.[1];
    const changes = [
      ...relationPositions(masked).filter(({ changedBy }) => changedBy !== null),
      ...(copied === undefined ? [] : [{ name: sqlObjectName(copied), changedBy: 'INSERT' as const }]),
    ].map(({ name, changedBy }) => ({
      name,
      changedBy: changedBy === null || (changedBy === 'INSERT' && replaces) ? ('MERGE' as const) : changedBy,
    }));
    for (const { name, changedBy } of changes) {
      changeRows(name, changedBy);
    }
    runRoutines({ names: referencedNames(masked), changes });
  };
  /**
   * The rows of `leaf` cannot violate the key: a column of it is NULL in all of them (`MATCH FULL`: every column), or
   * another key over the same columns holds, or held until this migration dropped it. `top`: the keys of the tables
   * above this one do not count.
   */
  const proven = (key: ForeignKeyDeclaration, leaf: string, top?: string): boolean => {
    const chain = withParents(leaf);
    const owners = top === undefined ? chain : chain.slice(0, chain.indexOf(top) + 1);
    return rows.hold(
      leaf,
      { ...key, referencedColumns: key.referencedColumns ?? primaryKeys.get(key.references) ?? null },
      [...foreignKeys.values()].filter((other) => other.holds && owners.includes(other.table)),
    );
  };
  /** The tables that hold the rows of `table`: of a partitioned one, the partitions. */
  const leavesOf = (table: string): string[] => {
    const { partitions } = descendantsOf(table);
    return partitions.length > 0 ? partitions.flatMap(leavesOf) : [table];
  };
  /** The tables under `table` whose rows may violate the key. */
  const unproven = (key: ForeignKeyDeclaration, table: string, top?: string): string[] =>
    leavesOf(table).filter((leaf) => rows.possible(leaf) && !proven(key, leaf, top));

  for (const file of files) {
    const becameScoped = new Set<string>();
    rows.reset();
    /** A constraint that is not a foreign key; one the server named itself is known by the ending of the name. */
    const isOtherConstraint = (table: string, name: string): boolean =>
      /_(?:check|not_null)\d*$/.test(name) ||
      reach(table, (each) => [...withParents(each), ...(inheritsFrom.get(each)?.keys() ?? [])]).some(
        (owner) => otherConstraints.has(keyOf(owner, name)),
      );
    const recordOthers = (table: string, element: string): void => {
      for (const [, raw = ''] of element.matchAll(new RegExp(MIGRATION_STATEMENT.namedConstraint, 'gi'))) {
        const name = sqlObjectName(raw);
        otherConstraints.set(keyOf(table, name), { table, name });
      }
    };
    /**
     * A key wrapped in a DO block is added as if it stood alone; when one of the block exists already, the exception
     * rolls back the whole block.
     */
    const unwrapped = function* (split: readonly SqlStatement[]): Generator<SqlStatement> {
      for (const statement of split) {
        const keys = wrappedKeyStatements(statement.text);
        const exists = keys?.some(({ masked }) => {
          const alter = MIGRATION_STATEMENT.alterTable.exec(masked);
          const added = MIGRATION_STATEMENT.addConstraint.exec(alter?.[3] ?? '')?.[1] ?? '';
          const table = sqlObjectName(alter?.[2] ?? '');
          const name = foreignKeyDeclaration(table, added)?.name ?? null;
          return (
            name !== null &&
            [foreignKeys, uniqueKeys, otherConstraints].some((known) => known.has(keyOf(table, name)))
          );
        });
        if (keys === null) {
          yield statement;
        } else if (exists !== true) {
          yield* keys;
        }
      }
    };
    const judgeCheck = (what: string, forced: readonly string[]): void => {
      if (forced.length === 0) {
        return;
      }
      if (Object.hasOwn(dataMigrations, file.name)) {
        usedDataMigrations.add(file.name);
        return;
      }
      violations.push(
        `${file.name}: ${what} is checked after FORCE ROW LEVEL SECURITY on ${[...new Set(forced)].join(', ')} — run by a role subject to the policies and without a scope context the server sees no rows there, and marks the key valid even when rows violate it; ` +
          'run the statement between NO FORCE and FORCE ROW LEVEL SECURITY on both tables of the key and their partitions, as separate statements of one transaction, or run the file under a role that bypasses RLS and add it to dataMigrations with a reason',
      );
    };
    const markScoped = (table: string): void => {
      const state = stateOf(table);
      if (!state.scoped) {
        state.scoped = true;
        becameScoped.add(table);
        // ADD COLUMN and RENAME COLUMN of a parent change its partitions and children too.
        const { partitions, children } = descendantsOf(table);
        for (const descendant of [...partitions, ...children]) {
          markScoped(descendant);
        }
      }
    };
    /** A new table whose columns the parser did not understand: in the list — protect it; notScoped — an allowance; otherwise a violation. */
    const unparsedTable = (table: string, form: string, forms: string): boolean => {
      if (scope.tables.includes(table)) {
        return true;
      }
      if (Object.hasOwn(notScoped, table)) {
        usedNotScoped.add(table);
        return false;
      }
      violations.push(
        `${file.name}: ${form} ${table} is not parsed (${forms}) — whether it has the column ${scope.column} cannot be determined; ` +
          'add the table to the scope list or to notScoped with a reason',
      );
      return false;
    };
    const conformingStrings = `${file.name}: standard_conforming_strings in a migration — where a string ends depends on it, and the gate parser would read something other than what the server executes`;
    let statements: ReturnType<typeof splitSqlStatements>;
    try {
      statements = splitSqlStatements(file.sql);
    } catch (error) {
      // Off, a backslash escapes a quote, and the text is cut in the wrong place: then this is the cause to name first.
      if (MIGRATION_STATEMENT.conformingStrings.test(file.sql)) {
        violations.push(conformingStrings);
      }
      violations.push(
        `${file.name}: SQL not parsed (${error instanceof Error ? error.message : String(error)})`,
      );
      continue;
    }
    if (statements.some(({ text }) => MIGRATION_STATEMENT.conformingStrings.test(text))) {
      violations.push(conformingStrings);
    }
    for (const statement of unwrapped(statements)) {
      // EXPLAIN ANALYZE executes the statement — it is judged; EXPLAIN without ANALYZE executes nothing.
      const executed = explainedStatement(statement);
      if (executed === null) {
        continue;
      }
      const { text, masked } = executed;
      const path = MIGRATION_STATEMENT.searchPath.exec(text);
      const sessionSchema = MIGRATION_STATEMENT.setSessionSchema.exec(text);
      const configuredPath = MIGRATION_STATEMENT.setConfigSearchPath.exec(text);
      if (
        (path !== null && searchPathMovesNames(path[1])) ||
        (sessionSchema !== null && searchPathMovesNames(sessionSchema[1])) ||
        (configuredPath !== null && searchPathMovesNames(configuredPath[1]?.replaceAll("''", "'")))
      ) {
        violations.push(
          `${file.name}: search_path without public first — the server resolves names without a schema not in public, while the gate reads them as public; write the schema explicitly`,
        );
      }
      if (MIGRATION_STATEMENT.unicodeEscapeClause.test(masked)) {
        violations.push(
          `${file.name}: UESCAPE — the gate does not parse Unicode names with their own escape character`,
        );
        continue;
      }
      if (MIGRATION_STATEMENT.createSchemaElements.test(masked)) {
        violations.push(
          `${file.name}: CREATE SCHEMA with elements (CREATE TABLE … inside) is not parsed by the gate — split it into separate statements`,
        );
        continue;
      }
      if (MIGRATION_STATEMENT.rollback.test(masked)) {
        violations.push(
          `${file.name}: ${masked.split(' ')[0]?.toUpperCase()} in a migration — the gate does not model a rollback, and a protection removed or enabled in the rolled back part would be read wrongly`,
        );
        continue;
      }
      if (MIGRATION_STATEMENT.storedSetting.test(masked) && scopeSetting.test(masked)) {
        violations.push(
          `${file.name}: SET ${scope.setting} stored in a role, a database, the server or a routine — whoever runs under it works in that scope without withScope; the context belongs to a transaction`,
        );
      }
      const silent = silentReads(masked, forcedThrough);
      if (silent !== null) {
        if (Object.hasOwn(dataMigrations, file.name)) {
          usedDataMigrations.add(file.name);
        } else {
          violations.push(
            `${file.name}: ${silent.what} after FORCE ROW LEVEL SECURITY — run by a role subject to the policies and without a scope context ${silent.outcome} and reports no error; ` +
              'run it under a role that bypasses RLS or with the context of each scope, check the row counts, and add the file to dataMigrations with a reason',
          );
        }
      }
      runStatement({ text, masked });
      const create = MIGRATION_STATEMENT.createTable.exec(masked);
      if (create !== null) {
        if (create[1] !== undefined) {
          continue; // a temporary table lives until the end of the migrator session
        }
        const table = sqlObjectName(create[4] ?? '');
        const before = states.get(table);
        if (create[3] !== undefined && before !== undefined && !before.assumed) {
          continue; // IF NOT EXISTS of an existing one — the server does nothing
        }
        const rest = (create[5] ?? '').trim();
        dropRelation(table, false);
        states.set(table, { ...fresh(false), foreign: create[2] !== undefined });
        const partition = MIGRATION_STATEMENT.partitionOf.exec(rest);
        const body = parenthesizedBody(rest);
        // Created conditionally or from a query, it may have rows. `AS (…)` inside the column list is an expression.
        if (
          create[3] === undefined &&
          (partition !== null || !MIGRATION_STATEMENT.asQuery.test(body?.rest ?? rest))
        ) {
          rows.emptied(table);
        }
        let scoped: boolean | null = null;
        if (partition !== null) {
          const parent = sqlObjectName(partition[1] ?? '');
          parentOf.set(table, parent);
          scoped = isScoped(parent);
        } else if (body !== null) {
          const elements = splitTopLevelCommas(body.body);
          for (const element of elements) {
            addForeignKey(
              file.name,
              foreignKeyDeclaration(table, element),
              // The table has no rows to check: here the server ignores NOT VALID.
              !MIGRATION_STATEMENT.unenforcedConstraint.test(element),
            );
            recordOthers(table, element);
            for (const key of keyDeclarations(element)) {
              addKey(table, key);
            }
          }
          if (!elements.some((element) => MIGRATION_STATEMENT.likeElement.test(element))) {
            const columns = elements
              .filter((element) => !MIGRATION_STATEMENT.tableConstraint.test(element))
              .map((element) => sqlObjectName(MIGRATION_STATEMENT.columnName.exec(element)?.[1] ?? ''));
            const parents = (MIGRATION_STATEMENT.inherits.exec(body.rest)?.[1] ?? '')
              .split(',')
              .map((parent) => parent.trim())
              .filter((parent) => parent !== '')
              .map(sqlObjectName);
            if (parents.length > 0) {
              inheritsFrom.set(table, new Map(parents.map((parent) => [parent, file.name])));
            }
            scoped = columns.includes(scope.column) || parents.some(isScoped);
            if (!scoped && MIGRATION_STATEMENT.asQuery.test(body.rest)) {
              // The list may be shorter than the query: the other columns keep the names of the query.
              scoped = null;
            }
          }
        }
        // `assumed`: an ALTER TABLE IF EXISTS before gave it the scope column, whether it existed is not known.
        if (before?.assumed === true && before.scoped) {
          scoped = true;
        }
        if (scoped ?? unparsedTable(table, 'CREATE TABLE', 'AS, LIKE, OF')) {
          markScoped(table);
        }
        continue;
      }
      const selectInto = MIGRATION_STATEMENT.selectInto.exec(masked);
      if (selectInto !== null) {
        if (selectInto[1] === undefined) {
          const table = sqlObjectName(selectInto[2] ?? '');
          dropRelation(table, false);
          states.set(table, fresh(false));
          if (unparsedTable(table, 'SELECT … INTO', 'a new table from a query')) {
            markScoped(table);
          }
        }
        continue;
      }
      const alter = MIGRATION_STATEMENT.alterTable.exec(masked);
      if (alter !== null) {
        let table = sqlObjectName(alter[2] ?? '');
        const actions = splitTopLevelCommas(alter[3] ?? '');
        if (derived.has(table)) {
          // The server accepts ALTER TABLE on a view.
          const texts = splitTopLevelCommas(MIGRATION_STATEMENT.alterTable.exec(text)?.[3] ?? '');
          for (const [index, action] of actions.entries()) {
            table = alterDerived(table, action, texts.length === actions.length ? texts[index] : undefined);
          }
          continue;
        }
        if (alter[1] !== undefined && !states.has(table)) {
          states.set(table, { ...fresh(false), assumed: true });
        }
        // Judged after all the actions: the server checks the rows last, and FORCE in the same statement applies already.
        const checks: (() => void)[] = [];
        // A key added here proves nothing about the rows until the statement is judged.
        const added: string[] = [];
        // Added NOT VALID: whether the rows hold it is known now, not when a later migration validates it.
        const unverified: string[] = [];
        const judgeKey = (
          key: ForeignKeyDeclaration,
          rowsOf = key.table,
          on = key.table,
          top?: string,
        ): void =>
          judgeCheck(
            `foreign key ${key.name ?? `(${key.columns.join(', ')})`} on ${on}`,
            unproven(key, rowsOf, top).filter(forcedScope),
          );
        for (const action of actions) {
          const state = stateOf(table);
          const check = uncheckedKeys(table, action);
          if (check?.kind === 'named') {
            const { name } = check;
            const at = withParents(table)
              .map((owner) => keyOf(owner, name))
              .find((id) => foreignKeys.has(id));
            const key = at === undefined ? undefined : foreignKeys.get(at);
            if (key === undefined && !isOtherConstraint(table, name)) {
              const on = table;
              checks.push(() =>
                judgeCheck(
                  `constraint ${name} on ${on} (the gate has not seen its declaration; a foreign key, it seems)`,
                  leavesOf(on).filter((leaf) => forcedScope(leaf) && rows.possible(leaf)),
                ),
              );
            } else if (key !== undefined && at !== undefined && !key.valid) {
              const on = table;
              checks.push(() => judgeKey(key, on, on));
              // Of one partition: the key of the others is still not checked.
              if (key.table === table) {
                added.push(at);
              }
            }
          } else if (check?.kind === 'rewritten') {
            const { column, toNull } = check;
            const tables = family(table);
            rows.rewritten(table, column);
            if (toNull) {
              rows.nulled(table, column);
            }
            for (const [id, key] of foreignKeys) {
              if (usesColumn(key, tables, column)) {
                // Every valid key of the column is checked again, so none of them proves another; a NOT VALID one is not.
                foreignKeys.set(id, { ...key, valid: false, holds: false });
                if (key.valid) {
                  added.push(id);
                  checks.push(() => judgeKey(key));
                } else if (key.holds) {
                  unverified.push(id);
                }
              }
            }
          } else if (check?.kind === 'added') {
            const { declaration } = check;
            checks.push(() => judgeKey(declaration));
          }
          const released = MIGRATION_STATEMENT.releaseConstraint.exec(action);
          for (const id of released === null
            ? []
            : withPartitionKeys(keyOf(table, sqlObjectName(released[1] ?? '')))) {
            const key = foreignKeys.get(id);
            if (key !== undefined) {
              foreignKeys.set(id, { ...key, valid: false, holds: false });
            }
          }
          const renamedConstraint = MIGRATION_STATEMENT.renameConstraint.exec(action);
          const column = addedColumn(action);
          const constraint = MIGRATION_STATEMENT.addConstraint.exec(action);
          const dropped = MIGRATION_STATEMENT.dropColumn.exec(action);
          const droppedConstraint = MIGRATION_STATEMENT.dropConstraint.exec(action);
          const renamedColumn = MIGRATION_STATEMENT.renameColumn.exec(action);
          const renamedTable = MIGRATION_STATEMENT.renameTable.exec(action);
          const movedSchema = MIGRATION_STATEMENT.setSchema.exec(action);
          const attached = MIGRATION_STATEMENT.attachPartition.exec(action);
          const detached = MIGRATION_STATEMENT.detachPartition.exec(action);
          const inherit = MIGRATION_STATEMENT.inherit.exec(action);
          const noInherit = MIGRATION_STATEMENT.noInherit.exec(action);
          const addedKeys = /^ADD /i.test(action) ? keyDeclarations(action.replace(/^ADD /i, '')) : [];
          for (const key of addedKeys) {
            addKey(table, key);
          }
          if (inherit !== null) {
            const parent = sqlObjectName(inherit[1] ?? '');
            const parents = inheritsFrom.get(table) ?? new Map<string, string>();
            parents.set(parent, file.name);
            inheritsFrom.set(table, parents);
            if (isScoped(parent)) {
              markScoped(table);
            }
          } else if (noInherit !== null) {
            inheritsFrom.get(table)?.delete(sqlObjectName(noInherit[1] ?? ''));
          } else if (MIGRATION_STATEMENT.enableRls.test(action)) {
            state.rls = true;
          } else if (MIGRATION_STATEMENT.disableRls.test(action)) {
            state.rls = false;
          } else if (MIGRATION_STATEMENT.forceRls.test(action)) {
            state.force = true;
          } else if (MIGRATION_STATEMENT.noForceRls.test(action)) {
            state.force = false;
          } else if (renamedTable !== null || movedSchema !== null) {
            const renamed = movedName(table, {
              name: renamedTable === null ? undefined : sqlObjectName(renamedTable[1] ?? ''),
              schema: movedSchema === null ? undefined : sqlObjectName(movedSchema[1] ?? ''),
            });
            renameRelation(table, renamed);
            if (becameScoped.delete(table)) {
              becameScoped.add(renamed);
            }
            table = renamed;
          } else if (renamedConstraint !== null) {
            const key = keyOf(table, sqlObjectName(renamedConstraint[1] ?? ''));
            const name = sqlObjectName(renamedConstraint[2] ?? '');
            const declaration = foreignKeys.get(key);
            if (declaration !== undefined) {
              foreignKeys.delete(key);
              foreignKeys.set(keyOf(table, name), { ...declaration, name });
            } else if (isOtherConstraint(table, sqlObjectName(renamedConstraint[1] ?? ''))) {
              otherConstraints.delete(key);
              otherConstraints.set(keyOf(table, name), { table, name });
            }
            const unique = uniqueKeys.get(key);
            if (unique !== undefined) {
              uniqueKeys.delete(key);
              uniqueKeys.set(keyOf(table, name), { ...unique, name });
            }
          } else if (renamedColumn !== null) {
            const from = sqlObjectName(renamedColumn[1] ?? '');
            const to = sqlObjectName(renamedColumn[2] ?? '');
            renameColumn(table, from, to);
            if (to === scope.column) {
              markScoped(table);
            } else if (from === scope.column) {
              const unscope = (relation: string): void => {
                stateOf(relation).scoped = false;
                const { partitions, children } = descendantsOf(relation);
                for (const descendant of [...partitions, ...children]) {
                  if (isScoped(descendant)) {
                    unscope(descendant);
                  }
                }
              };
              unscope(table);
            }
          } else if (constraint !== null) {
            const declaration = foreignKeyDeclaration(table, constraint[1] ?? '');
            const id = addForeignKey(file.name, declaration, false);
            if (id !== null && !MIGRATION_STATEMENT.unverifiedConstraint.test(action)) {
              added.push(id);
            } else if (id !== null && !MIGRATION_STATEMENT.unenforcedConstraint.test(action)) {
              unverified.push(id);
            }
            recordOthers(table, action);
          } else if (column !== null) {
            const id = addForeignKey(
              file.name,
              foreignKeyDeclaration(table, action.replace(/^ADD /i, '')),
              false,
            );
            if (id !== null && !MIGRATION_STATEMENT.unverifiedConstraint.test(action)) {
              added.push(id);
            }
            if (!column.filled) {
              rows.nulled(table, column.name);
            }
            recordOthers(table, action);
            if (column.name === scope.column) {
              markScoped(table);
            }
          } else if (droppedConstraint !== null) {
            const key = keyOf(table, sqlObjectName(droppedConstraint[1] ?? ''));
            dropForeignKey(key);
            otherConstraints.delete(key);
            dropKey(key, droppedConstraint[2] !== undefined);
          } else if (dropped !== null) {
            dropColumn(table, sqlObjectName(dropped[1] ?? ''), dropped[2] !== undefined);
          } else if (attached !== null) {
            const partition = sqlObjectName(attached[1] ?? '');
            parentOf.set(partition, table);
            const parents = withParents(table);
            const on = table;
            checks.push(() => {
              for (const [id, key] of [...foreignKeys]) {
                if (!parents.includes(key.table)) {
                  continue;
                }
                // Of the rows of the partition only its own columns and keys tell.
                if (key.valid) {
                  judgeKey(key, partition, on, partition);
                } else if (key.holds && unproven(key, partition, partition).length > 0) {
                  foreignKeys.set(id, { ...key, holds: false });
                }
              }
            });
            if (state.scoped) {
              markScoped(partition);
            }
          } else if (detached !== null) {
            // A partition with the scope column became standalone: to the list or to notScoped.
            const partition = sqlObjectName(detached[1] ?? '');
            const parents = withParents(table);
            rows.referencedGone(partition);
            parentOf.delete(partition);
            for (const [id, key] of [...foreignKeys]) {
              // No row may refer to the partition: hidden rows of either side read as none.
              if (parents.includes(key.references) && key.valid) {
                const from = leavesOf(key.table).filter(
                  (leaf) => rows.possible(leaf) && rows.refer(leaf, key),
                );
                const to = leavesOf(partition).filter(rows.possible);
                if (from.length > 0 && to.length > 0) {
                  checks.push(() =>
                    judgeCheck(
                      `foreign key ${key.name} on ${key.table}`,
                      [...from, ...to].filter(forcedScope),
                    ),
                  );
                }
              } else if (parents.includes(key.references)) {
                foreignKeys.set(id, { ...key, holds: false });
              }
              // The partition keeps the constraints of the tables above it as its own.
              if (
                parents.includes(key.table) &&
                ![...foreignKeys.values()].some(
                  (own) => own.table === partition && (own.name === key.name || sameColumnsKey(own, key)),
                )
              ) {
                foreignKeys.set(keyOf(partition, key.name), { ...key, table: partition });
              }
            }
            for (const { table: owner, name } of [...otherConstraints.values()]) {
              if (parents.includes(owner)) {
                otherConstraints.set(keyOf(partition, name), { table: partition, name });
              }
            }
            const primary = parents.map((parent) => primaryKeys.get(parent)).find((key) => key !== undefined);
            if (primary !== undefined && !primaryKeys.has(partition)) {
              primaryKeys.set(partition, primary);
            }
          } else if (MIGRATION_STATEMENT.rlsAction.test(action)) {
            violations.push(
              `${file.name}: ALTER TABLE ${table} ${action} — the gate did not read this action about row level security`,
            );
          }
        }
        for (const judge of checks) {
          judge();
        }
        for (const id of unverified) {
          const key = foreignKeys.get(id);
          if (key !== undefined && unproven(key, key.table).length === 0) {
            foreignKeys.set(id, { ...key, holds: true });
          }
        }
        for (const id of added.flatMap(withPartitionKeys)) {
          const key = foreignKeys.get(id);
          if (key !== undefined) {
            foreignKeys.set(id, { ...key, valid: true, holds: true });
          }
        }
        continue;
      }
      const createPolicy = MIGRATION_STATEMENT.createPolicy.exec(masked);
      const alterPolicy = MIGRATION_STATEMENT.alterPolicy.exec(masked);
      const changed = createPolicy ?? alterPolicy;
      if (changed !== null) {
        let name = sqlObjectName(changed[1] ?? '');
        const table = sqlObjectName(changed[2] ?? '');
        const onTable =
          policies.get(table) ??
          new Map<string, { form: PolicyForm | null; file: string; altered: boolean }>();
        policies.set(table, onTable);
        // The prefix `… POLICY name ON table` is the same in the text and in the mask: it has no literals.
        const tail = text.slice(changed[0].length).trim();
        const renamed = alterPolicy === null ? null : MIGRATION_STATEMENT.renameTable.exec(tail);
        let form: PolicyForm | null;
        if (renamed !== null) {
          form = onTable.get(name)?.form ?? null;
          onTable.delete(name);
          name = sqlObjectName(renamed[1] ?? '');
        } else if (alterPolicy !== null) {
          const before = onTable.get(name)?.form;
          form = before === undefined || before === null ? null : policyForm(tail, before);
        } else {
          form = policyForm(tail);
        }
        onTable.set(name, { form, file: file.name, altered: alterPolicy !== null });
        judgeIsolation(table);
        continue;
      }
      const dropPolicy = MIGRATION_STATEMENT.dropPolicy.exec(masked);
      if (dropPolicy !== null) {
        const name = sqlObjectName(dropPolicy[1] ?? '');
        const table = sqlObjectName(dropPolicy[2] ?? '');
        if (name === scope.policyName) {
          stateOf(table).policy = false;
        }
        policies.get(table)?.delete(name);
        continue;
      }
      const dropTable = MIGRATION_STATEMENT.dropTable.exec(masked);
      if (dropTable !== null) {
        for (const name of dropTable[1]?.match(anyName) ?? []) {
          dropRelation(sqlObjectName(name), dropTable[2] !== undefined);
        }
        continue;
      }
      const createView = MIGRATION_STATEMENT.createView.exec(masked);
      if (createView !== null) {
        const name = sqlObjectName(createView[2] ?? '');
        // A temporary view lives until the end of the migrator session.
        if (createView[1] === undefined) {
          derived.set(name, {
            kind: 'view',
            invoker: viewIsInvoker(MIGRATION_STATEMENT.viewOptions.exec(text)?.[1]),
            file: file.name,
            names: referencedNames(createView[3] ?? '').filter((other) => other !== name),
            relations: fromClauseNames(createView[3] ?? ''),
            sources: viewSources(createView[3] ?? ''),
          });
        }
        continue;
      }
      const createMaterialized = MIGRATION_STATEMENT.createMaterializedView.exec(masked);
      if (createMaterialized !== null) {
        const name = sqlObjectName(createMaterialized[1] ?? '');
        const query = createMaterialized[2] ?? '';
        if (!derived.has(name)) {
          derived.set(name, {
            kind: 'matview',
            invoker: false,
            file: file.name,
            names: referencedNames(query).filter((other) => other !== name),
            relations: fromClauseNames(query),
            sources: viewSources(query),
          });
        }
        continue;
      }
      const alterView = MIGRATION_STATEMENT.alterView.exec(masked);
      if (alterView !== null) {
        const name = sqlObjectName(alterView[2] ?? '');
        alterDerived(name, alterView[3] ?? '', MIGRATION_STATEMENT.alterView.exec(text)?.[3]);
        continue;
      }
      const dropView = MIGRATION_STATEMENT.dropView.exec(masked);
      if (dropView !== null) {
        for (const name of dropView[1]?.match(anyName) ?? []) {
          dropRelation(sqlObjectName(name), dropView[2] !== undefined);
        }
        continue;
      }
      const createRule = MIGRATION_STATEMENT.createRule.exec(masked);
      if (createRule !== null) {
        const name = sqlObjectName(createRule[1] ?? '');
        const table = sqlObjectName(createRule[2] ?? '');
        rules.set(keyOf(table, name), {
          table,
          name,
          file: file.name,
          names: referencedNames(createRule[3] ?? ''),
        });
        continue;
      }
      const dropRule = MIGRATION_STATEMENT.dropRule.exec(masked);
      if (dropRule !== null) {
        rules.delete(keyOf(sqlObjectName(dropRule[2] ?? ''), sqlObjectName(dropRule[1] ?? '')));
        continue;
      }
      const alterRule = MIGRATION_STATEMENT.alterRule.exec(masked);
      if (alterRule !== null) {
        const table = sqlObjectName(alterRule[2] ?? '');
        const key = keyOf(table, sqlObjectName(alterRule[1] ?? ''));
        const rule = rules.get(key);
        if (rule !== undefined) {
          const name = sqlObjectName(alterRule[3] ?? '');
          rules.delete(key);
          rules.set(keyOf(table, name), { ...rule, name });
        }
        continue;
      }
      const dropSchema = MIGRATION_STATEMENT.dropSchema.exec(masked);
      const renameSchema = MIGRATION_STATEMENT.renameSchema.exec(masked);
      if (dropSchema !== null || renameSchema !== null) {
        const schemas =
          dropSchema === null
            ? [sqlObjectName(renameSchema?.[1] ?? '')]
            : splitTopLevelCommas(dropSchema[1] ?? '').map(sqlObjectName);
        const to = renameSchema === null ? null : sqlObjectName(renameSchema[2] ?? '');
        for (const schema of schemas) {
          for (const name of [...states.keys(), ...derived.keys()].filter((each) => inSchema(each, schema))) {
            if (to === null) {
              dropRelation(name, dropSchema?.[2]?.trim().toUpperCase() === 'CASCADE');
            } else {
              const renamed = movedName(name, { schema: to });
              renameRelation(name, renamed);
              if (becameScoped.delete(name)) {
                becameScoped.add(renamed);
              }
            }
          }
          for (const [name, overloads] of [...routines].filter(([each]) => inSchema(each, schema))) {
            routines.delete(name);
            if (to !== null) {
              routines.set(movedName(name, { schema: to }), overloads);
            }
          }
        }
        continue;
      }
      if (/^ALTER SCHEMA .* OWNER TO /i.test(masked)) {
        continue;
      }
      if (MIGRATION_STATEMENT.dropOwned.test(masked)) {
        violations.push(
          `${file.name}: DROP OWNED — which tables, policies and views it drops is not in the text; drop them by name`,
        );
        continue;
      }
      const imported = MIGRATION_STATEMENT.importForeignSchema.exec(masked);
      if (imported !== null) {
        const schema = sqlObjectName(imported[2] ?? '');
        const names = splitTopLevelCommas(imported[1] ?? '');
        if (names.length === 0) {
          violations.push(
            `${file.name}: IMPORT FOREIGN SCHEMA without LIMIT TO — which foreign tables it creates is not in the text; name them with LIMIT TO (…)`,
          );
        }
        for (const name of names) {
          const table = movedName(sqlObjectName(name), { schema });
          dropRelation(table, false);
          states.set(table, { ...fresh(false), foreign: true });
          if (unparsedTable(table, 'IMPORT FOREIGN SCHEMA', 'its columns are on the foreign server')) {
            markScoped(table);
          }
        }
        continue;
      }
      const grantedRoutine = MIGRATION_STATEMENT.grantRoutine.exec(masked);
      if (grantedRoutine !== null) {
        const fileFunctions = new Set<string>(
          SERVER_FILE_FUNCTIONS.flatMap((name) => [name, `pg_catalog.${name}`]),
        );
        const granted =
          grantedRoutine[1] === undefined
            ? (grantedRoutine[2]?.match(anyName) ?? [])
                .map(sqlObjectName)
                .filter((schema) => schema === 'pg_catalog')
                .map((schema) => `ALL FUNCTIONS IN SCHEMA ${schema}`)
            : grantedRoutine[1]
                .replace(/\([^)]*\)/g, '')
                .split(',')
                .map((name) => sqlObjectName(name.trim()))
                .filter((name) => fileFunctions.has(name))
                .map((name) => name.replace(/^pg_catalog\./, ''));
        for (const name of granted) {
          violations.push(
            `${file.name}: GRANT EXECUTE ON ${name} — a server file reading function reads table files past RLS`,
          );
        }
        continue;
      }
      const grant = MIGRATION_STATEMENT.grantRole.exec(masked);
      if (grant !== null) {
        const granted = (grant[1] ?? '').split(',').map((role) => sqlObjectName(role.trim()));
        for (const role of granted.filter((candidate) => forbiddenRoles.has(candidate))) {
          violations.push(
            `${file.name}: GRANT ${role} — membership in the cross-scope access role, in a server file access role or in pg_read_all_data (it reads pg_statistic, with values of all scopes) removes isolation with one command`,
          );
        }
        continue;
      }
      const renamedRole = MIGRATION_STATEMENT.renameRole.exec(masked);
      if (renamedRole !== null) {
        const [from, to] = [sqlObjectName(renamedRole[1] ?? ''), sqlObjectName(renamedRole[2] ?? '')];
        for (const policy of [...policies.values()].flatMap((onTable) => [...onTable.values()])) {
          if (policy.form !== null) {
            const roles = policy.form.roles.map((role) => (role === from ? to : role));
            policy.form = { ...policy.form, roles };
          }
        }
        continue;
      }
      const createRole = MIGRATION_STATEMENT.createRole.exec(masked);
      const alterGroup = MIGRATION_STATEMENT.alterGroupAdd.exec(masked);
      if (createRole !== null || alterGroup !== null) {
        const created = sqlObjectName((createRole ?? alterGroup)?.[1] ?? '');
        const rest = createRole?.[2] ?? '';
        const names = (list: string | undefined): string[] => (list?.match(anyName) ?? []).map(sqlObjectName);
        const joins = names(MIGRATION_STATEMENT.roleInRole.exec(rest)?.[1]).filter((role) =>
          forbiddenRoles.has(role),
        );
        const membersOfForbidden =
          forbiddenRoles.has(created) &&
          (alterGroup !== null ||
            MIGRATION_STATEMENT.roleMembers.test(rest.replace(MIGRATION_STATEMENT.roleInRole, '')));
        for (const role of [...joins, ...(membersOfForbidden ? [created] : [])]) {
          violations.push(
            `${file.name}: membership in ${role} (CREATE ROLE … IN ROLE / ROLE, ALTER GROUP … ADD USER) — the cross-scope access role, a server file access role or pg_read_all_data removes isolation with one command`,
          );
        }
      }
      const attributes = MIGRATION_STATEMENT.roleAttributes.exec(masked);
      if (attributes !== null) {
        const attribute = attributes[1]?.toUpperCase();
        violations.push(
          `${file.name}: a role with ${attribute} — ${
            attribute === 'REPLICATION'
              ? 'a logical decoding slot reads the rows of all scopes'
              : attribute === 'CREATEROLE'
                ? 'below Postgres 16 it grants itself membership in any role without superuser rights (including the cross-scope access role)'
                : 'RLS does not apply to it'
          }`,
        );
        continue;
      }
      const createdRoutine = MIGRATION_STATEMENT.createRoutineName.exec(masked);
      if (createdRoutine !== null) {
        const name = sqlObjectName(createdRoutine[1] ?? '');
        const facts = routineFacts({ text, masked }, name, createdRoutine[0].length, file.name);
        const kept = (routines.get(name) ?? []).filter(
          (overload) =>
            !(/^CREATE OR REPLACE /i.test(masked) && sameArguments(overload.arguments, facts.arguments)),
        );
        routines.set(name, [...kept, facts]);
        leakproof(file.name, name, masked);
        continue;
      }
      const createIndex = MIGRATION_STATEMENT.createUniqueIndex.exec(masked);
      if (createIndex !== null) {
        const columns = splitTopLevelCommas(createIndex[3] ?? '').map((column) =>
          sqlObjectName(MIGRATION_STATEMENT.columnName.exec(column)?.[1] ?? ''),
        );
        addKey(sqlObjectName(createIndex[2] ?? ''), {
          name: createIndex[1] === undefined ? null : sqlObjectName(createIndex[1]),
          kind: 'index',
          columns,
        });
        continue;
      }
      const dropIndex = MIGRATION_STATEMENT.dropIndex.exec(masked);
      if (dropIndex !== null) {
        for (const raw of dropIndex[1]?.match(anyName) ?? []) {
          const name = nameParts(raw).at(-1);
          for (const [key] of [...uniqueKeys].filter(
            ([, entry]) => entry.kind === 'index' && entry.name === name,
          )) {
            dropKey(key, dropIndex[2] !== undefined);
          }
        }
        continue;
      }
      const createTrigger = MIGRATION_STATEMENT.createTrigger.exec(masked);
      if (createTrigger !== null) {
        const [name, table] = [sqlObjectName(createTrigger[1] ?? ''), sqlObjectName(createTrigger[3] ?? '')];
        const events = createTrigger[2]?.toUpperCase().match(/\b(?:INSERT|UPDATE|DELETE|TRUNCATE)\b/g) ?? [];
        triggers.set(keyOf(table, name), {
          table,
          name,
          events,
          routine: sqlObjectName(createTrigger[4] ?? ''),
        });
        continue;
      }
      const dropTrigger = MIGRATION_STATEMENT.dropTrigger.exec(masked);
      if (dropTrigger !== null) {
        triggers.delete(keyOf(sqlObjectName(dropTrigger[2] ?? ''), sqlObjectName(dropTrigger[1] ?? '')));
        continue;
      }
      const alterTrigger = MIGRATION_STATEMENT.alterTrigger.exec(masked);
      if (alterTrigger !== null) {
        const table = sqlObjectName(alterTrigger[2] ?? '');
        const key = keyOf(table, sqlObjectName(alterTrigger[1] ?? ''));
        const trigger = triggers.get(key);
        if (trigger !== undefined) {
          const name = sqlObjectName(alterTrigger[3] ?? '');
          triggers.delete(key);
          triggers.set(keyOf(table, name), { ...trigger, name });
        }
        continue;
      }
      const droppedRoutines = MIGRATION_STATEMENT.dropRoutine.exec(masked);
      if (droppedRoutines !== null) {
        for (const item of splitTopLevelCommas(droppedRoutines[2] ?? '')) {
          const [, raw = '', rest = ''] = MIGRATION_STATEMENT.routineName.exec(item) ?? [];
          const name = sqlObjectName(raw);
          const overloads = routines.get(name) ?? [];
          const list = parenthesizedBody(rest)?.body ?? null;
          const gone = matchingOverloads(overloads, list, droppedRoutines[1] !== undefined) ?? [];
          const left = overloads.filter((overload) => !gone.includes(overload));
          routines.set(name, left);
          if (left.length === 0) {
            for (const [key] of [...triggers].filter(([, trigger]) => trigger.routine === name)) {
              triggers.delete(key);
            }
          }
        }
        continue;
      }
      const alterRoutine = MIGRATION_STATEMENT.alterRoutine.exec(masked);
      if (alterRoutine !== null) {
        const name = sqlObjectName(alterRoutine[1] ?? '');
        const list = parenthesizedBody(alterRoutine[2] ?? '');
        const action = list?.rest ?? alterRoutine[2] ?? '';
        const overloads = routines.get(name) ?? [];
        const matching = matchingOverloads(overloads, list?.body ?? null);
        // Which overload is not known: a change that widens access is taken for all of them, one that narrows it for none.
        const affected = matching ?? overloads;
        const renamed = MIGRATION_STATEMENT.renameTable.exec(action);
        const moved = MIGRATION_STATEMENT.setSchema.exec(action);
        if (renamed !== null || moved !== null) {
          const to = movedName(name, {
            name: renamed === null ? undefined : sqlObjectName(renamed[1] ?? ''),
            schema: moved === null ? undefined : sqlObjectName(moved[1] ?? ''),
          });
          routines.set(
            name,
            matching === null ? overloads : overloads.filter((overload) => !matching.includes(overload)),
          );
          routines.set(to, [...(routines.get(to) ?? []), ...affected]);
          for (const [key, trigger] of [...triggers].filter(([, { routine }]) => routine === name)) {
            triggers.set(key, { ...trigger, routine: to });
          }
        } else if (MIGRATION_STATEMENT.routineOwner.test(action)) {
          if (affected.length === 0) {
            violations.push(
              `${file.name}: ALTER FUNCTION ${name} OWNER TO — the function was not created in these migrations: whether it runs with owner rights over scope data cannot be determined`,
            );
          } else if (
            affected.some(
              (routine) =>
                routine.definer &&
                routineReach(routines, name, routine, nextRoutines, routineTouches) !== null,
            )
          ) {
            violations.push(
              `${file.name}: ALTER FUNCTION ${name} OWNER TO — a SECURITY DEFINER function touches a scope table: the new owner decides whether it passes the policies`,
            );
          }
        } else if (MIGRATION_STATEMENT.securityDefiner.test(action)) {
          if (affected.length === 0) {
            violations.push(
              `${file.name}: ALTER … SECURITY DEFINER of ${name} — the function body is not visible here; a function with owner rights bypasses the scope RLS`,
            );
          }
          for (const routine of affected) {
            routine.definer = true;
            routine.file = file.name;
          }
        } else if (MIGRATION_STATEMENT.securityInvoker.test(action)) {
          for (const routine of matching ?? []) {
            routine.definer = false;
          }
        } else {
          for (const routine of affected) {
            routine.names = withPathSchemas(routine.names, searchPathSchemas(text));
          }
          leakproof(file.name, name, action);
        }
        continue;
      }
      if (MIGRATION_STATEMENT.protectionHead.test(masked)) {
        violations.push(
          `${file.name}: the gate did not read the statement "${masked.slice(0, 80)}" — whether it changes the scope protection cannot be determined`,
        );
      }
    }
    for (const [table, state] of states) {
      if (!state.scoped || state.foreign) {
        continue;
      }
      const missing = [
        state.rls ? null : 'ENABLE ROW LEVEL SECURITY',
        state.force ? null : 'FORCE ROW LEVEL SECURITY',
        state.policy ? null : `policy ${scope.policyName}${wrongPolicy(table)}`,
      ].filter((item): item is string => item !== null);
      if (missing.length === 0) {
        state.protectedOnce = true;
      } else if (state.protectedOnce) {
        violations.push(`${file.name}: ${table} — the scope protection is removed: no ${missing.join(', ')}`);
        state.protectedOnce = false;
      } else if (becameScoped.has(table)) {
        if (Object.hasOwn(adoptedLater, table)) {
          usedAdopted.add(table);
        } else {
          violations.push(
            `${file.name}: ${table} gets the column ${scope.column}, but the migration does not enable ${missing.join(', ')}`,
          );
        }
      }
    }
  }

  const scopedTables = [...states].filter(([, state]) => state.scoped).map(([table]) => table);
  for (const table of scope.tables) {
    const state = states.get(table);
    if (state === undefined || !state.scoped) {
      violations.push(
        `${table} is in the scope list, but ${state === undefined ? 'the migrations do not create it' : `it has no column ${scope.column}`}`,
      );
    } else if (!(state.rls && state.force && state.policy)) {
      violations.push(
        `${table} is in the scope list, but by the end of the migrations the protection is not complete`,
      );
    }
  }
  const rootOf = (table: string, depth = 0): string => {
    const parent = parentOf.get(table);
    return parent === undefined || depth > 32 ? table : rootOf(parent, depth + 1);
  };
  for (const table of scopedTables) {
    if (states.get(table)?.foreign === true) {
      if (Object.hasOwn(notScoped, table)) {
        usedNotScoped.add(table);
      } else {
        violations.push(
          `${table}: a foreign table with the column ${scope.column} — it has no RLS, the rows of all scopes are read under the rights of the user mapping`,
        );
      }
      continue;
    }
    if (!scope.tables.includes(rootOf(table))) {
      violations.push(
        `${table}: the column ${scope.column} exists, but the table is not in the scope list; add it, or, for a table that is read before the scope is known (memberships of a user), name the column otherwise`,
      );
    }
    const { rls, force, policy } = states.get(table) ?? fresh(true);
    if (
      scope.maintenanceRole !== null &&
      rls &&
      force &&
      policy &&
      policies.get(table)?.has(scope.maintenancePolicyName) !== true
    ) {
      violations.push(
        `${table}: no policy ${scope.maintenancePolicyName} by the end of the migrations — the role ${scope.maintenanceRole} sees no rows there, and the startup check refuses it; add the output of scopePolicySql(scope, { policies: 'maintenance' })`,
      );
    }
  }
  for (const [table, onTable] of policies) {
    if (!isScoped(table)) {
      continue;
    }
    for (const [name, { form, file, altered }] of onTable) {
      const problems = name === scope.policyName ? isolationProblems(form) : [];
      if (problems.length > 0) {
        violations.push(
          `${file}: the policy ${name} on ${table}${altered ? ' after ALTER POLICY' : ''} is not the right one: ${problems.join('; ')}; replace it by the output of scopePolicySql`,
        );
      }
      if (name === scope.policyName || form?.permissive === false) {
        continue;
      }
      if (name === scope.maintenancePolicyName && scope.maintenanceRole !== null) {
        if (!maintenanceOk(form)) {
          violations.push(
            `${file}: the policy ${name} on ${table} is not the one the package builds — the cross-scope access role sees all rows only without a scope context`,
          );
        }
      } else {
        violations.push(
          `${file}: the permissive policy ${name} on ${table} — it is combined with the scope policy through OR and widens access`,
        );
      }
    }
  }
  for (const [child, parents] of inheritsFrom) {
    if (!isScoped(child)) {
      continue;
    }
    for (const [parent, file] of parents) {
      if (!isScoped(parent)) {
        violations.push(
          `${file}: ${child} inherits ${parent} without the column ${scope.column} — a query to ${parent} reads and changes the rows of ${child} of all scopes, TRUNCATE erases them`,
        );
      }
    }
  }
  for (const [name, relation] of derived) {
    if ((relation.kind === 'view' && relation.invoker) || !touchesScope(relation.names, new Set([name]))) {
      continue;
    }
    if (Object.hasOwn(notScoped, name)) {
      usedNotScoped.add(name);
    } else {
      violations.push(
        relation.kind === 'matview'
          ? `${relation.file}: the materialized view ${name} over scope data — it has no RLS, REFRESH stores the rows visible to whoever refreshed it, for everyone`
          : `${relation.file}: the view ${name} over scope data without security_invoker = true — the policies are applied to its owner`,
      );
    }
  }
  violations.push(...definerViolations(routines, nextRoutines, routineTouches, notScoped, usedNotScoped));
  for (const rule of rules.values()) {
    if (!touchesScope([rule.table, ...rule.names])) {
      continue;
    }
    violations.push(
      `${rule.file}: the rule ${rule.name} on ${rule.table} concerns scope data — it runs with the rights of the table owner; replace it with a trigger`,
    );
  }
  for (const key of foreignKeys.values()) {
    if (!isScoped(key.references) && !scope.tables.includes(rootOf(key.references))) {
      continue;
    }
    const position = key.columns.indexOf(scope.column);
    // Unknown at the key: a table that references itself, or a parent whose primary key was declared after it was read.
    const referenced = key.referencedColumns ?? primaryKeys.get(key.references) ?? null;
    if (referenced === null || position === -1 || referenced[position] !== scope.column) {
      violations.push(
        `${key.file}: the foreign key ${key.name} ${key.table} → ${key.references} without a pair of ${scope.column} columns` +
          `${referenced === null ? ' (the parent columns are not given, the parent primary key is unknown)' : ''} — the key check and cascades go past RLS; ` +
          `key (${scope.column}, …) REFERENCES ${key.references} (${scope.column}, …)`,
      );
    } else if (key.cleared.includes(scope.column)) {
      violations.push(
        `${key.file}: the foreign key ${key.name} ${key.table} → ${key.references} sets ${scope.column} to NULL or to its default — the rows leave their scope; name the other columns: SET NULL (…), Postgres 15+`,
      );
    }
  }
  violations.push(
    ...allowanceProblems('adoptedLater', adoptedLater, usedAdopted).unused,
    ...allowanceProblems('notScoped', notScoped, usedNotScoped).unused,
    ...allowanceProblems('dataMigrations', dataMigrations, usedDataMigrations).unused,
  );
  return { violations, scopedTables: scopedTables.sort(), usedNotScoped: [...usedNotScoped].sort() };
}
