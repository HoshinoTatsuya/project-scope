import { MIGRATION_STATEMENT } from '../constants/migration-statement.constant';
import type { SqlStatement } from '../types/sql-statement.type';

/**
 * The statement that the server WILL EXECUTE: `EXPLAIN ANALYZE <statement>` executes the
 * statement (CREATE TABLE … AS, CREATE MATERIALIZED VIEW are created), a plain
 * `EXPLAIN` only builds a plan (null: nothing to judge). An ANALYZE parameter with
 * a value that cannot be parsed executes it (cannot determine = stricter).
 */
export function explainedStatement(statement: SqlStatement): SqlStatement | null {
  const explain = MIGRATION_STATEMENT.explain.exec(statement.masked);
  if (explain === null) {
    return statement;
  }
  const analyze =
    /\bANALY[SZ]E\b/i.test(explain[2] ?? '') ||
    (explain[1] ?? '').split(',').some((option) => {
      const [name, value] = option.trim().split(/\s+/);
      return /^ANALY[SZ]E$/i.test(name ?? '') && !/^(?:false|off|0|no)$/i.test(value ?? 'true');
    });
  if (!analyze) {
    return null;
  }
  const masked = explain[3] ?? '';
  return { masked, text: MIGRATION_STATEMENT.explain.exec(statement.text)?.[3] ?? masked };
}
