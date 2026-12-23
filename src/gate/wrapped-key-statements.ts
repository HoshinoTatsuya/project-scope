import { MIGRATION_STATEMENT } from '../constants/migration-statement.constant';
import type { SqlStatement } from '../types/sql-statement.type';
import { foreignKeyDeclaration } from './foreign-key-declaration';
import { splitSqlStatements } from './split-sql-statements';

/**
 * The one form of a `DO` block that is read as the statements inside: drizzle-kit wrapped every foreign key in it before
 * it wrote a plain `ALTER TABLE`,
 * `DO $$ BEGIN ALTER TABLE … ADD CONSTRAINT … FOREIGN KEY …; EXCEPTION WHEN duplicate_object THEN null; END $$`.
 * Null: another block, or another statement.
 */
export function wrappedKeyStatements(text: string): SqlStatement[] | null {
  const block = MIGRATION_STATEMENT.wrappedKeys.exec(text);
  const body = block?.[2];
  // The line ends are gone from the text: where a comment ends is not known.
  if (body === undefined || body.includes('--')) {
    return null;
  }
  const statements = splitSqlStatements(body);
  const isKey = ({ masked }: SqlStatement): boolean => {
    const alter = MIGRATION_STATEMENT.alterTable.exec(masked);
    const added = MIGRATION_STATEMENT.addConstraint.exec(alter?.[3] ?? '');
    return added !== null && foreignKeyDeclaration('', added[1] ?? '') !== null;
  };
  return statements.every(isKey) ? statements : null;
}
