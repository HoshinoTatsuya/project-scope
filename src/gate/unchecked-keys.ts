import { MIGRATION_STATEMENT } from '../constants/migration-statement.constant';
import { SQL_NAME_PATTERN } from '../constants/sql-name-pattern.constant';
import type { KeyCheck } from '../types/key-check.type';
import { addedColumn } from './added-column';
import { castOperand } from './cast-operand';
import { foreignKeyDeclaration } from './foreign-key-declaration';
import { nameParts } from './name-parts';
import { sqlObjectName } from './sql-object-name';

/**
 * What foreign key an `ALTER TABLE` action makes the server check against the rows that are already in the table. The
 * server reads those rows as the role that runs the statement: under FORCE and without a scope context there are none,
 * and the key is marked valid even when rows violate it. No check of rows, null: `NOT VALID`, `NOT ENFORCED`, a new
 * column whose rows are NULL. ATTACH and DETACH PARTITION are not here: which keys they check depends on the parents.
 */
export function uncheckedKeys(table: string, action: string): KeyCheck | null {
  const named =
    MIGRATION_STATEMENT.validateConstraint.exec(action) ?? MIGRATION_STATEMENT.enforceConstraint.exec(action);
  if (named !== null) {
    return { kind: 'named', name: sqlObjectName(named[1] ?? '') };
  }
  const retyped = MIGRATION_STATEMENT.columnTypeUsing.exec(action);
  if (retyped !== null) {
    const column = sqlObjectName(retyped[1] ?? '');
    const value = castOperand(retyped[2] ?? '');
    // `USING doc_id::bigint` keeps the value; the key held before it holds after.
    return new RegExp(`^${SQL_NAME_PATTERN.qualified}$`).test(value) && nameParts(value).at(-1) === column
      ? null
      : { kind: 'rewritten', column, toNull: /^NULL$/i.test(value) };
  }
  const expression = MIGRATION_STATEMENT.columnExpression.exec(action);
  if (expression !== null) {
    return { kind: 'rewritten', column: sqlObjectName(expression[1] ?? ''), toNull: false };
  }
  if (!/^ADD /i.test(action) || MIGRATION_STATEMENT.unverifiedConstraint.test(action)) {
    return null;
  }
  const declaration = foreignKeyDeclaration(table, action.replace(/^ADD /i, ''));
  return declaration === null ||
    (!MIGRATION_STATEMENT.addConstraint.test(action) && addedColumn(action)?.checked !== true)
    ? null
    : { kind: 'added', declaration };
}
