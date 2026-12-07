import { deepFreeze } from '../deep-freeze';
import { SQL_NAME_PATTERN } from './sql-name-pattern.constant';

/**
 * Forms of migration statements that the coverage gate reads (by the text without
 * comments and literals, spaces reduced to one). Without the g flag: a shared
 * dictionary does not hold `lastIndex`.
 */
export const MIGRATION_STATEMENT = {
  createTable: new RegExp(
    `^CREATE (?:(?:GLOBAL |LOCAL )?(TEMP|TEMPORARY) |UNLOGGED )?TABLE (IF NOT EXISTS )?(${SQL_NAME_PATTERN.qualified}) ?(.*)$`,
    'i',
  ),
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
    String.raw`^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(${SQL_NAME_PATTERN.qualified})(?: ?\*)? (.*)$`,
    'i',
  ),
  enableRls: /^ENABLE ROW LEVEL SECURITY$/i,
  disableRls: /^DISABLE ROW LEVEL SECURITY$/i,
  forceRls: /^FORCE ROW LEVEL SECURITY$/i,
  noForceRls: /^NO FORCE ROW LEVEL SECURITY$/i,
  addColumn: new RegExp(`^ADD (?:COLUMN )?(?:IF NOT EXISTS )?(${SQL_NAME_PATTERN.identifier})`, 'i'),
  /** `ADD [CONSTRAINT name] FOREIGN KEY …` — without the word ADD in the group. */
  addConstraint: /^ADD ((?:CONSTRAINT|FOREIGN)\b.*)$/i,
  dropColumn: new RegExp(`^DROP (?:COLUMN )?(?:IF EXISTS )?(${SQL_NAME_PATTERN.identifier})`, 'i'),
  dropConstraint: new RegExp(`^DROP CONSTRAINT (?:IF EXISTS )?(${SQL_NAME_PATTERN.identifier})`, 'i'),
  renameColumn: new RegExp(
    `^RENAME (?:COLUMN )?(${SQL_NAME_PATTERN.identifier}) TO (${SQL_NAME_PATTERN.identifier})$`,
    'i',
  ),
  renameTable: new RegExp(`^RENAME TO (${SQL_NAME_PATTERN.identifier})$`, 'i'),
  setSchema: new RegExp(`^SET SCHEMA (${SQL_NAME_PATTERN.identifier})$`, 'i'),
  inherit: new RegExp(`^INHERIT (${SQL_NAME_PATTERN.qualified})$`, 'i'),
  noInherit: new RegExp(`^NO INHERIT (${SQL_NAME_PATTERN.qualified})$`, 'i'),
  /** `[CONSTRAINT name] PRIMARY KEY (columns)` — a table element or an ADD action (without ADD). */
  primaryKey: new RegExp(`^(?:CONSTRAINT ${SQL_NAME_PATTERN.identifier} )?PRIMARY KEY ?\\(([^)]*)\\)`, 'i'),
  columnPrimaryKey: /\bPRIMARY KEY\b/i,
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
  dropTable: new RegExp(`^DROP TABLE (?:IF EXISTS )?(${SQL_NAME_PATTERN.qualifiedList})`, 'i'),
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
    `^DROP (?:MATERIALIZED )?VIEW (?:IF EXISTS )?(${SQL_NAME_PATTERN.qualifiedList})`,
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
  /** `INSERT INTO target [AS alias] [(columns)]`: the target, which an INSERT writes and does not read. */
  insertTarget: new RegExp(
    `\\bINSERT INTO ${SQL_NAME_PATTERN.qualified}(?: (?:AS )?(?!SELECT\\b|VALUES\\b|DEFAULT\\b|OVERRIDING\\b)${SQL_NAME_PATTERN.identifier})?(?: ?\\([^)]*\\))?`,
    'i',
  ),
  conformingStrings: /\bstandard_conforming_strings\b/i,
  unicodeEscapeClause: /\bUESCAPE\b/i,
  /** GRANT of a role (without `ON`): who gets the membership. */
  grantRole: /^GRANT (?!.*\bON\b)(.+?) TO (.+)$/i,
  /**
   * Role attributes that remove isolation: bypassing RLS, a logical decoding
   * slot, CREATEROLE (below Postgres 16 — membership in any role without
   * superuser rights; the gate does not know the server version).
   */
  roleAttributes:
    /^(?:CREATE|ALTER) (?:ROLE|USER|GROUP)\b.*(?<!NO)\b(BYPASSRLS|SUPERUSER|REPLICATION|CREATEROLE)\b/i,
  /** `CREATE ROLE name …`: the rest is for `IN ROLE`/`IN GROUP` and `ROLE`/`ADMIN`/`USER` (members of the new role). */
  createRole: new RegExp(`^CREATE (?:ROLE|USER|GROUP) (${SQL_NAME_PATTERN.identifier})(.*)$`, 'i'),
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
  dropRoutine: /^DROP (?:FUNCTION|PROCEDURE|ROUTINE) (?:IF EXISTS )?(.+?)(?: CASCADE| RESTRICT)?$/i,
  alterRoutineOwner: new RegExp(
    `^ALTER (?:FUNCTION|PROCEDURE|ROUTINE) (${SQL_NAME_PATTERN.qualified}) ?(?:\\([^)]*\\) ?)?OWNER TO\\b`,
    'i',
  ),
  alterRoutineRename: new RegExp(
    `^ALTER (?:FUNCTION|PROCEDURE|ROUTINE) (${SQL_NAME_PATTERN.qualified}) ?(?:\\([^)]*\\) ?)?RENAME TO (${SQL_NAME_PATTERN.identifier})$`,
    'i',
  ),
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
    /^(?:SET (?:SESSION |LOCAL )?|ALTER (?:ROLE|USER|DATABASE) .*?\bSET )search_path ?(?:TO|=) ?(.+)$/i,
  /** `set_config('search_path', '<value>', …)` — by the statement text. */
  setConfigSearchPath: /\bset_config ?\( ?'search_path' ?, ?(?:'((?:[^']|'')*)')?/i,
  alterRoutine: /^ALTER (?:FUNCTION|PROCEDURE)\b/i,
  securityDefiner: /\bSECURITY DEFINER\b/i,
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
