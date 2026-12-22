import { MIGRATION_STATEMENT } from '../constants/migration-statement.constant';
import { SQL_NAME_PATTERN } from '../constants/sql-name-pattern.constant';
import type { KeyDeclaration } from '../types/key-declaration.type';
import { sqlObjectName } from './sql-object-name';

/** The primary key and the unique constraints of a CREATE TABLE element or of an ADD action (without `ADD`). */
export function keyDeclarations(element: string): KeyDeclaration[] {
  const nameOf = (raw: string | undefined): string | null => (raw === undefined ? null : sqlObjectName(raw));
  const kindOf = (word: string | undefined): KeyDeclaration['kind'] =>
    /^PRIMARY/i.test(word ?? '') ? 'primary' : 'unique';
  const table = MIGRATION_STATEMENT.tableKey.exec(element);
  if (table !== null) {
    const columns = (table[3] ?? '').split(',').map((column) => sqlObjectName(column.trim()));
    return [{ name: nameOf(table[1]), kind: kindOf(table[2]), columns }];
  }
  const column = MIGRATION_STATEMENT.columnName.exec(
    element.replace(/^COLUMN (?:IF NOT EXISTS )?/i, ''),
  )?.[1];
  if (MIGRATION_STATEMENT.tableConstraint.test(element) || column === undefined) {
    return [];
  }
  const own = new RegExp(
    `(?:\\bCONSTRAINT (${SQL_NAME_PATTERN.identifier}) )?\\b(PRIMARY KEY|UNIQUE)\\b`,
    'gi',
  );
  return [...element.slice(column.length).matchAll(own)].map((match) => ({
    name: nameOf(match[1]),
    kind: kindOf(match[2]),
    columns: [sqlObjectName(column)],
  }));
}
