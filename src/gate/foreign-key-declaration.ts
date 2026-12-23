import { MIGRATION_STATEMENT } from '../constants/migration-statement.constant';
import type { ForeignKeyDeclaration } from '../types/foreign-key-declaration.type';
import { sqlObjectName } from './sql-object-name';

/**
 * A foreign key in a CREATE TABLE element or an ALTER TABLE ADD action (without
 * `ADD`): a table constraint `[CONSTRAINT name] FOREIGN KEY (…) REFERENCES …`
 * or a column constraint `column type … REFERENCES …`. No key — null.
 * A name that is not given is null: which one the server generates depends on the names already taken.
 */
export function foreignKeyDeclaration(table: string, element: string): ForeignKeyDeclaration | null {
  const namesOf = (list: string): string[] =>
    list
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .map(sqlObjectName);
  const cleared = (key: RegExpExecArray, columns: readonly string[]): string[] =>
    [...element.slice(key.index).matchAll(new RegExp(MIGRATION_STATEMENT.clearingAction, 'gi'))].flatMap(
      (action) => (action[1] === undefined ? [...columns] : namesOf(action[1])),
    );
  const matchFull = /\bMATCH FULL\b/i.test(element);
  const tableKey = MIGRATION_STATEMENT.tableForeignKey.exec(element);
  if (tableKey !== null) {
    const columns = namesOf(tableKey[2] ?? '');
    return {
      name: tableKey[1] === undefined ? null : sqlObjectName(tableKey[1]),
      table,
      columns,
      references: sqlObjectName(tableKey[3] ?? ''),
      referencedColumns: tableKey[4] === undefined ? null : namesOf(tableKey[4]),
      cleared: cleared(tableKey, columns),
      matchFull,
    };
  }
  if (MIGRATION_STATEMENT.tableConstraint.test(element)) {
    return null;
  }
  const columnKey = MIGRATION_STATEMENT.columnForeignKey.exec(element);
  const column = MIGRATION_STATEMENT.columnName.exec(
    element.replace(/^COLUMN (?:IF NOT EXISTS )?/i, ''),
  )?.[1];
  if (columnKey === null || column === undefined) {
    return null;
  }
  const columns = [sqlObjectName(column)];
  return {
    name: columnKey[1] === undefined ? null : sqlObjectName(columnKey[1]),
    table,
    columns,
    references: sqlObjectName(columnKey[2] ?? ''),
    referencedColumns: columnKey[3] === undefined ? null : namesOf(columnKey[3]),
    cleared: cleared(columnKey, columns),
    matchFull,
  };
}
