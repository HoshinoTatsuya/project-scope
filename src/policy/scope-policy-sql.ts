import { SCOPE_IDENTIFIER } from '../constants/scope-identifier.constant';
import { normalizeTableName } from '../scope/normalize-table-name';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopePolicySqlOptions } from '../types/scope-policy-sql-options.type';
import { scopeTableStatements } from './scope-table-statements';

/**
 * The migration SQL that enables scope isolation on tables: for each one ENABLE
 * and FORCE ROW LEVEL SECURITY and the isolation policy (see `scopePredicateSql`:
 * without context — zero rows and a write refusal). The statements are separated by
 * `--> statement-breakpoint` (the drizzle-kit separator; for the server it is a
 * comment, the text also runs as a whole).
 */
export function scopePolicySql(scope: ProjectScope, options: ScopePolicySqlOptions = {}): string {
  const tables = (options.tables ?? scope.tables).map((table) => {
    if (typeof table !== 'string' || !SCOPE_IDENTIFIER.qualifiedName.test(table)) {
      throw new Error(`scopePolicySql: table "${String(table)}" must be a name or schema.name in lower case`);
    }
    return normalizeTableName(table);
  });
  if (tables.length === 0) {
    throw new Error('scopePolicySql: the table list is empty');
  }
  return `${tables
    .flatMap((table) => scopeTableStatements(scope, table))
    .join(';\n--> statement-breakpoint\n')};\n`;
}
