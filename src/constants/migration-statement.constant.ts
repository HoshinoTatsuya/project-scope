import { deepFreeze } from '../deep-freeze';
import { SQL_NAME_PATTERN } from './sql-name-pattern.constant';

/**
 * Forms of migration statements that the coverage gate reads (by the text without
 * comments and literals, spaces reduced to one). Without the g flag: a shared
 * dictionary does not hold `lastIndex`.
 */
export const MIGRATION_STATEMENT = {
  createTable: new RegExp(
    `^CREATE (?:(?:GLOBAL |LOCAL )?(TEMP|TEMPORARY) |UNLOGGED |(FOREIGN) )?TABLE (IF NOT EXISTS )?(${SQL_NAME_PATTERN.qualified}) ?(.*)$`,
    'i',
  ),
  /** `CREATE TABLE name (columns) AS query` — by the text after the column list, which may name fewer columns. */
  asQuery: /(?:^| )AS (?:\(|(?:SELECT|WITH|TABLE|VALUES|EXECUTE)\b)/i,
  /** `SELECT … INTO table FROM …` is the same new table as CREATE TABLE AS. */
  selectInto: new RegExp(
    `^(?:WITH .*? )?SELECT (?:(?!\\bFROM\\b).)*?(?<!INSERT )\\bINTO (?:(?:GLOBAL |LOCAL )?(TEMP|TEMPORARY) |UNLOGGED )?(?:TABLE )?(${SQL_NAME_PATTERN.qualified})`,
    'i',
  ),
  partitionOf: new RegExp(`^PARTITION OF (${SQL_NAME_PATTERN.qualified})`, 'i'),
  inherits: /\bINHERITS ?\(([^)]*)\)/i,
  tableConstraint: /^(?:CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN|EXCLUDE)\b/i,
  likeElement: /^LIKE\b/i,
  columnName: new RegExp(`^(${SQL_NAME_PATTERN.identifier})`),
  alterTable: new RegExp(
    String.raw`^ALTER (?:FOREIGN )?TABLE (IF EXISTS )?(?:ONLY )?(${SQL_NAME_PATTERN.qualified})(?: ?\*)? (.*)$`,
    'i',
  ),
  enableRls: /^ENABLE ROW LEVEL SECURITY$/i,
  disableRls: /^DISABLE ROW LEVEL SECURITY$/i,
  forceRls: /^FORCE ROW LEVEL SECURITY$/i,
  noForceRls: /^NO FORCE ROW LEVEL SECURITY$/i,
  addColumn: new RegExp(`^ADD (?:COLUMN )?(?:IF NOT EXISTS )?(${SQL_NAME_PATTERN.identifier})`, 'i'),
  /** `ADD [CONSTRAINT name] FOREIGN KEY …` — without the word ADD in the group. */
  addConstraint: /^ADD ((?:CONSTRAINT|FOREIGN)\b.*)$/i,
  /** The names of the constraints of a column or a table that are not foreign keys. */
  namedConstraint: `\\bCONSTRAINT (${SQL_NAME_PATTERN.identifier}) (?:CHECK|NOT NULL|NULL|UNIQUE|PRIMARY|EXCLUDE|DEFAULT|GENERATED)\\b`,
  dropColumn: new RegExp(`^DROP (?:COLUMN )?(?:IF EXISTS )?(${SQL_NAME_PATTERN.identifier})( CASCADE)?`, 'i'),
  validateConstraint: new RegExp(`^VALIDATE CONSTRAINT (${SQL_NAME_PATTERN.identifier})$`, 'i'),
  /** Postgres 18+: a key that was `NOT ENFORCED` is checked against the rows when it becomes enforced. */
  enforceConstraint: new RegExp(
    `^ALTER CONSTRAINT (${SQL_NAME_PATTERN.identifier}) (?:.* )?(?<!NOT )ENFORCED\\b`,
    'i',
  ),
  /** A constraint that is added without a look at the existing rows. */
  unverifiedConstraint: /\bNOT (?:VALID|ENFORCED)\b/i,
  unenforcedConstraint: /\bNOT ENFORCED\b/i,
  /** `ALTER CONSTRAINT … NOT ENFORCED`: from here on the rows are not checked. */
  releaseConstraint: new RegExp(
    `^ALTER CONSTRAINT (${SQL_NAME_PATTERN.identifier}) (?:.* )?NOT ENFORCED\\b`,
    'i',
  ),
  /** `ALTER COLUMN name TYPE … USING expression`. */
  columnTypeUsing: new RegExp(
    `^ALTER (?:COLUMN )?(${SQL_NAME_PATTERN.identifier}) (?:SET DATA )?TYPE .*?\\bUSING ?(.+)$`,
    'i',
  ),
  /** `ALTER COLUMN name SET EXPRESSION AS (…)`: a generated column with new values. */
  columnExpression: new RegExp(
    `^ALTER (?:COLUMN )?(${SQL_NAME_PATTERN.identifier}) SET EXPRESSION AS\\b`,
    'i',
  ),
  /** A `DO` block with nothing but `ALTER TABLE` statements and a handler for what exists already. */
  wrappedKeys:
    /^DO (\$\w*\$) ?BEGIN (ALTER TABLE .+?) ?EXCEPTION WHEN (?:duplicate_object|others) THEN null ?; ?END ?;? ?\1(?: LANGUAGE plpgsql)?$/i,
  /** The body of a `DO` block with its quotes; the clause LANGUAGE stands on either side of it. */
  doBody: /^DO (?:LANGUAGE \S+ )?(.+?)(?: LANGUAGE \S+)?$/i,
  /** The text of a prepared statement stands elsewhere. */
  runPrepared: /^(?:EXECUTE\b|CREATE .* AS EXECUTE\b)/i,
  /** A statement that may change rows or call a routine that does. */
  runsQuery:
    /^(?:SELECT|WITH|VALUES|INSERT|UPDATE|DELETE|MERGE|COPY|CALL|PREPARE|REFRESH|CREATE (?:(?:GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED) )*(?:TABLE|MATERIALIZED VIEW) .* AS\b)/i,
  /** The names after TRUNCATE; the second group: `CASCADE`. */
  truncate: /^TRUNCATE (?:TABLE )?(.+?)(?: (?:RESTART|CONTINUE) IDENTITY)?(?: (CASCADE|RESTRICT))?$/i,
  /** `COPY table [(columns)] FROM …`: the rows are written. */
  copyFrom: new RegExp(`^COPY (${SQL_NAME_PATTERN.qualified}) ?(?:\\([^)]*\\) ?)?FROM\\b`, 'i'),
  renameConstraint: new RegExp(
    `^RENAME CONSTRAINT (${SQL_NAME_PATTERN.identifier}) TO (${SQL_NAME_PATTERN.identifier})$`,
    'i',
  ),
  /** An ALTER TABLE action about RLS, in any wording. */
  rlsAction: /\bROW LEVEL SECURITY\b/i,
  dropConstraint: new RegExp(
    `^DROP CONSTRAINT (?:IF EXISTS )?(${SQL_NAME_PATTERN.identifier})( CASCADE)?`,
    'i',
  ),
  renameColumn: new RegExp(
    `^RENAME (?:COLUMN )?(${SQL_NAME_PATTERN.identifier}) TO (${SQL_NAME_PATTERN.identifier})$`,
    'i',
  ),
  renameTable: new RegExp(`^RENAME TO (${SQL_NAME_PATTERN.identifier})$`, 'i'),
  setSchema: new RegExp(`^SET SCHEMA (${SQL_NAME_PATTERN.identifier})$`, 'i'),
  inherit: new RegExp(`^INHERIT (${SQL_NAME_PATTERN.qualified})$`, 'i'),
  noInherit: new RegExp(`^NO INHERIT (${SQL_NAME_PATTERN.qualified})$`, 'i'),
  /** `[CONSTRAINT name] PRIMARY KEY | UNIQUE (columns)` — a table element or an ADD action (without ADD). */
  tableKey: new RegExp(
    `^(?:CONSTRAINT (${SQL_NAME_PATTERN.identifier}) )?(PRIMARY KEY|UNIQUE)(?: NULLS (?:NOT )?DISTINCT)? ?\\(([^)]*)\\)`,
    'i',
  ),
  /** `CREATE UNIQUE INDEX [name] ON table (columns)` without a predicate: a foreign key may rest on it. */
  createUniqueIndex: new RegExp(
    `^CREATE UNIQUE INDEX (?:CONCURRENTLY )?(?:IF NOT EXISTS )?(?:(?!ON\\b)(${SQL_NAME_PATTERN.identifier}) )?ON (?:ONLY )?(${SQL_NAME_PATTERN.qualified}) ?(?:USING \\w+ ?)?\\(([^()]*)\\)(?!.* WHERE )`,
    'i',
  ),
  dropIndex: new RegExp(
    `^DROP INDEX (?:CONCURRENTLY )?(?:IF EXISTS )?(${SQL_NAME_PATTERN.qualifiedList})( CASCADE)?`,
    'i',
  ),
  attachPartition: new RegExp(`^ATTACH PARTITION (${SQL_NAME_PATTERN.qualified})`, 'i'),
  /** `DETACH PARTITION partition [CONCURRENTLY | FINALIZE]` — the partition becomes a standalone table. */
  detachPartition: new RegExp(
    `^DETACH PARTITION (${SQL_NAME_PATTERN.qualified})(?: (?:CONCURRENTLY|FINALIZE))?$`,
    'i',
  ),
  createPolicy: new RegExp(
    `^CREATE POLICY (${SQL_NAME_PATTERN.identifier}) ON (${SQL_NAME_PATTERN.qualified})`,
    'i',
  ),
  dropPolicy: new RegExp(
    `^DROP POLICY (?:IF EXISTS )?(${SQL_NAME_PATTERN.identifier}) ON (${SQL_NAME_PATTERN.qualified})`,
    'i',
  ),
  alterPolicy: new RegExp(
    `^ALTER POLICY (${SQL_NAME_PATTERN.identifier}) ON (${SQL_NAME_PATTERN.qualified})`,
    'i',
  ),
  dropTable: new RegExp(
    `^DROP (?:FOREIGN )?TABLE (?:IF EXISTS )?(${SQL_NAME_PATTERN.qualifiedList})( CASCADE)?`,
    'i',
  ),
  createView: new RegExp(
    `^CREATE (?:OR REPLACE )?(TEMP |TEMPORARY )?(?:RECURSIVE )?VIEW (${SQL_NAME_PATTERN.qualified}) ?(.*)$`,
    'i',
  ),
  /** The `WITH (…)` parameters of a view — by the statement TEXT (the value can be a string). */
  viewOptions: new RegExp(
    `^CREATE (?:OR REPLACE )?(?:TEMP |TEMPORARY )?(?:RECURSIVE )?VIEW ${SQL_NAME_PATTERN.qualified} ?(?:\\([^)]*\\) ?)?WITH ?\\(([^)]*)\\)`,
    'i',
  ),
  createMaterializedView: new RegExp(
    `^CREATE MATERIALIZED VIEW (?:IF NOT EXISTS )?(${SQL_NAME_PATTERN.qualified}) ?(.*)$`,
    'i',
  ),
  alterView: new RegExp(
    `^ALTER (MATERIALIZED )?VIEW (?:IF EXISTS )?(${SQL_NAME_PATTERN.qualified}) (.*)$`,
    'i',
  ),
  viewSetOptions: /^(SET|RESET) ?\(([^)]*)\)$/i,
  dropView: new RegExp(
    `^DROP (?:MATERIALIZED )?VIEW (?:IF EXISTS )?(${SQL_NAME_PATTERN.qualifiedList})( CASCADE)?`,
    'i',
  ),
  createRule: new RegExp(
    `^CREATE (?:OR REPLACE )?RULE (${SQL_NAME_PATTERN.identifier}) AS ON (?:SELECT|INSERT|UPDATE|DELETE) TO (${SQL_NAME_PATTERN.qualified})(.*)$`,
    'i',
  ),
  dropRule: new RegExp(
    `^DROP RULE (?:IF EXISTS )?(${SQL_NAME_PATTERN.identifier}) ON (${SQL_NAME_PATTERN.qualified})`,
    'i',
  ),
  alterRule: new RegExp(
    `^ALTER RULE (${SQL_NAME_PATTERN.identifier}) ON (${SQL_NAME_PATTERN.qualified}) RENAME TO (${SQL_NAME_PATTERN.identifier})$`,
    'i',
  ),
  dropSchema: new RegExp(
    `^DROP SCHEMA (?:IF EXISTS )?(${SQL_NAME_PATTERN.identifier}(?: ?, ?${SQL_NAME_PATTERN.identifier})*)( CASCADE| RESTRICT)?$`,
    'i',
  ),
  renameSchema: new RegExp(
    `^ALTER SCHEMA (${SQL_NAME_PATTERN.identifier}) RENAME TO (${SQL_NAME_PATTERN.identifier})$`,
    'i',
  ),
  /** `IMPORT FOREIGN SCHEMA remote [LIMIT TO (tables) | EXCEPT (…)] FROM SERVER s INTO schema`. */
  importForeignSchema: new RegExp(
    `^IMPORT FOREIGN SCHEMA ${SQL_NAME_PATTERN.identifier}(?: LIMIT TO ?\\(([^)]*)\\))?.*? INTO (${SQL_NAME_PATTERN.identifier})`,
    'i',
  ),
  dropOwned: /^DROP OWNED BY\b/i,
  /** Statements that decide the protection: one that no pattern above has read is a violation, not a pass. */
  protectionHead:
    /^(?:CREATE|ALTER|DROP) (?:OR REPLACE )?(?:(?:GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED|RECURSIVE|MATERIALIZED|FOREIGN) )*(?:TABLE|VIEW|POLICY|RULE|FUNCTION|PROCEDURE|ROUTINE)\b|^IMPORT FOREIGN SCHEMA\b|^(?:DROP|ALTER) SCHEMA\b/i,
  /** `CREATE SCHEMA … CREATE TABLE …`: the schema elements are statements inside a statement. */
  createSchemaElements: new RegExp(
    `^CREATE SCHEMA (?:IF NOT EXISTS )?(?:(?!AUTHORIZATION\\b)${SQL_NAME_PATTERN.identifier} )?(?:AUTHORIZATION ${SQL_NAME_PATTERN.identifier} )?(?:CREATE|GRANT)\\b`,
    'i',
  ),
  rollback: /^(?:ROLLBACK|ABORT)\b/i,
  /**
   * A data change: `[WITH …] INSERT|UPDATE|DELETE|MERGE`, by the mask. The group is the first data-changing
   * command, which can sit in a `WITH` query (`WITH gone AS (DELETE FROM …) INSERT …`).
   */
  dataChange: /^(?:WITH\b.*?\b)?(INSERT|UPDATE|DELETE|MERGE)\b/i,
  refreshMaterializedView: new RegExp(
    `^REFRESH MATERIALIZED VIEW (?:CONCURRENTLY )?(${SQL_NAME_PATTERN.qualified})`,
    'i',
  ),
  /** A statement that keeps the result of a query: a new table, a stored view, a file of COPY, a sequence. */
  storedQuery:
    /^(?:(CREATE (?:[A-Z]+ )*TABLE)\b.*\bAS\b|(CREATE MATERIALIZED VIEW)\b|(COPY) ?\(|(?:WITH\b.* )?(SELECT)\b.*(?:\bINTO\b|\bsetval ?\())/i,
  truncateCascade: `\\bTRUNCATE (?:TABLE )?((?:ONLY )?${SQL_NAME_PATTERN.qualified}(?: ?, ?(?:ONLY )?${SQL_NAME_PATTERN.qualified})*)(?: (?:RESTART|CONTINUE) IDENTITY)? CASCADE\\b`,
  /** Groups: the name, the events, the table, the function. */
  createTrigger: new RegExp(
    `^CREATE (?:OR REPLACE )?(?:CONSTRAINT )?TRIGGER (${SQL_NAME_PATTERN.identifier}) (?:BEFORE|AFTER|INSTEAD OF) (.+?) ON (${SQL_NAME_PATTERN.qualified}) .*\\bEXECUTE (?:FUNCTION|PROCEDURE) (${SQL_NAME_PATTERN.qualified})`,
    'i',
  ),
  dropTrigger: new RegExp(
    `^DROP TRIGGER (?:IF EXISTS )?(${SQL_NAME_PATTERN.identifier}) ON (${SQL_NAME_PATTERN.qualified})`,
    'i',
  ),
  alterTrigger: new RegExp(
    `^ALTER TRIGGER (${SQL_NAME_PATTERN.identifier}) ON (${SQL_NAME_PATTERN.qualified}) RENAME TO (${SQL_NAME_PATTERN.identifier})$`,
    'i',
  ),
  /** Any mention but `= on`, the server default and a line of every pg_dump file. */
  conformingStrings: /\bstandard_conforming_strings\b(?!\s*(?:=|TO)\s*'?on\b)/i,
  unicodeEscapeClause: /\bUESCAPE\b/i,
  /** GRANT of a role (without `ON`): who gets the membership. */
  grantRole: /^GRANT (?!.*\bON\b)(.+?) TO (.+)$/i,
  /**
   * Role attributes that remove isolation: bypassing RLS, a logical decoding
   * slot, CREATEROLE (below Postgres 16 — membership in any role without
   * superuser rights; the gate does not know the server version).
   */
  roleAttributes: new RegExp(
    `^(?:CREATE|ALTER) (?:ROLE|USER|GROUP) ${SQL_NAME_PATTERN.identifier} (?!RENAME TO\\b|(?:IN DATABASE .*)?(?:SET|RESET)\\b)(?:.* )?(BYPASSRLS|SUPERUSER|REPLICATION|CREATEROLE)\\b`,
    'i',
  ),
  /** `CREATE ROLE name …`: the rest is for `IN ROLE`/`IN GROUP` and `ROLE`/`ADMIN`/`USER` (members of the new role). */
  createRole: new RegExp(`^CREATE (?:ROLE|USER|GROUP) (${SQL_NAME_PATTERN.identifier})(.*)$`, 'i'),
  renameRole: new RegExp(
    `^ALTER (?:ROLE|USER|GROUP) (${SQL_NAME_PATTERN.identifier}) RENAME TO (${SQL_NAME_PATTERN.identifier})$`,
    'i',
  ),
  roleInRole: /\bIN (?:ROLE|GROUP) (.+)$/i,
  roleMembers: /(?<!\bIN )\b(?:ROLE|ADMIN|USER) (.+)$/i,
  alterGroupAdd: new RegExp(`^ALTER GROUP (${SQL_NAME_PATTERN.identifier}) ADD USER (.+)$`, 'i'),
  createRoutine: /^CREATE (?:OR REPLACE )?(?:FUNCTION|PROCEDURE)\b/i,
  /** `CREATE [OR REPLACE] FUNCTION|PROCEDURE name(` — the routine name (overloads are not distinguished). */
  createRoutineName: new RegExp(
    `^CREATE (?:OR REPLACE )?(?:FUNCTION|PROCEDURE) (${SQL_NAME_PATTERN.qualified}) ?\\(`,
    'i',
  ),
  /** The routine language — by the mask (the body is cut out); without LANGUAGE it is `BEGIN ATOMIC` (sql). */
  routineLanguage: /\bLANGUAGE ([A-Za-z_][A-Za-z0-9_]*)\b/i,
  /** Dynamic SQL in a plpgsql body: the query text is assembled at execution. */
  dynamicSql: /\bEXECUTE\b/i,
  dropRoutine: /^DROP (?:FUNCTION|PROCEDURE|ROUTINE) (IF EXISTS )?(.+?)( CASCADE| RESTRICT)?$/i,
  /** `ALTER FUNCTION|PROCEDURE|ROUTINE name [(arguments)] action`: the rest is read by `parenthesizedBody`. */
  alterRoutine: new RegExp(
    `^ALTER (?:FUNCTION|PROCEDURE|ROUTINE) (${SQL_NAME_PATTERN.qualified}) ?(.*)$`,
    'i',
  ),
  routineOwner: /^OWNER TO\b/i,
  routineName: new RegExp(`^(${SQL_NAME_PATTERN.qualified}) ?(.*)$`),
  /** `GRANT … ON FUNCTION|PROCEDURE|ROUTINE list TO` and `… ON ALL FUNCTIONS IN SCHEMA schemas TO`. */
  grantRoutine:
    /^GRANT .*?\bON (?:(?:FUNCTION|PROCEDURE|ROUTINE) (.+?)|ALL (?:FUNCTIONS|PROCEDURES|ROUTINES) IN SCHEMA (.+?)) TO\b/i,
  /**
   * `EXPLAIN` before a statement: with ANALYZE the statement IS EXECUTED (CREATE TABLE …
   * AS, CREATE MATERIALIZED VIEW), without it only the plan. Groups: the parameters in
   * parentheses, the old notation (`ANALYZE VERBOSE`), the statement itself.
   */
  explain: /^EXPLAIN (?:\(([^)]*)\) ?|((?:(?:ANALY[SZ]E|VERBOSE) )*))(.+)$/i,
  /**
   * `search_path` for a session, a role or a database: the server resolves names without a schema
   * by it, while the gate reads them as public. The value is by the text (it can be a string).
   */
  searchPath:
    /^(?:SET (?:SESSION |LOCAL )?|ALTER (?:ROLE|USER|DATABASE|SYSTEM)\b.*?\bSET )(?:"search_path"|search_path) ?(?:TO|=) ?(.+)$/i,
  /** The standard alias of `SET search_path`: `SET SCHEMA 'name'`. */
  setSessionSchema: /^SET (?:SESSION |LOCAL )?SCHEMA ?(?:TO |= ?)?(.+)$/i,
  /** `set_config('search_path', '<value>', …)` — by the statement text. */
  setConfigSearchPath: /\bset_config ?\( ?'search_path' ?, ?(?:'((?:[^']|'')*)')?/i,
  securityDefiner: /\bSECURITY DEFINER\b/i,
  securityInvoker: /\bSECURITY INVOKER\b/i,
  leakproof: /(?<!\bNOT )\bLEAKPROOF\b/i,
  /** Where a stored setting can be given: a role, a database, the server, a routine. */
  storedSetting:
    /^(?:ALTER (?:ROLE|USER|DATABASE|SYSTEM|FUNCTION|PROCEDURE|ROUTINE)|CREATE (?:OR REPLACE )?(?:FUNCTION|PROCEDURE))\b/i,
  /** `ON DELETE | UPDATE SET NULL | DEFAULT [(columns)]` of a foreign key. */
  clearingAction: /\bON (?:DELETE|UPDATE) SET (?:NULL|DEFAULT)(?: ?\(([^)]*)\))?/i,
  /** A table constraint `[CONSTRAINT name] FOREIGN KEY (…) REFERENCES parent [(…)]`. */
  tableForeignKey: new RegExp(
    `^(?:CONSTRAINT (${SQL_NAME_PATTERN.identifier}) )?FOREIGN KEY ?\\(([^)]*)\\) ?REFERENCES (${SQL_NAME_PATTERN.qualified}) ?(?:\\(([^)]*)\\))?`,
    'i',
  ),
  /** A column constraint `… [CONSTRAINT name] REFERENCES parent [(column)]`. */
  columnForeignKey: new RegExp(
    `(?:\\bCONSTRAINT (${SQL_NAME_PATTERN.identifier}) )?\\bREFERENCES (${SQL_NAME_PATTERN.qualified}) ?(?:\\(([^)]*)\\))?`,
    'i',
  ),
} as const;

deepFreeze(MIGRATION_STATEMENT);
