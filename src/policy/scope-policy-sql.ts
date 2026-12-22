import { SCOPE_IDENTIFIER } from '../constants/scope-identifier.constant';
import { normalizeTableName } from '../scope/normalize-table-name';
import { quoteIdentifier } from '../scope/quote-identifier';
import { refuseUnknownKeys } from '../scope/refuse-unknown-keys';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopePolicySqlOptions } from '../types/scope-policy-sql-options.type';
import { maintenancePolicySql } from './maintenance-policy-sql';
import { scopeTableStatements } from './scope-table-statements';

/**
 * The migration SQL that enables scope isolation on tables: for each one ENABLE
 * and FORCE ROW LEVEL SECURITY and the isolation policy (see `scopePredicateSql`:
 * without context — zero rows and a write refusal). The statements are separated by
 * `--> statement-breakpoint` (the drizzle-kit separator; for the server it is a
 * comment, the text also runs as a whole). With `policies: 'maintenance'` — only the policy of the cross-scope
 * access role, for tables that are already protected.
 */
export function scopePolicySql(scope: ProjectScope, options: ScopePolicySqlOptions = {}): string {
  refuseUnknownKeys('scopePolicySql', options, ['tables', 'policies']);
  const policies = options.policies ?? 'all';
  if (policies !== 'all' && policies !== 'maintenance') {
    throw new Error(`scopePolicySql: policies must be all or maintenance, got ${JSON.stringify(policies)}`);
  }
  const role = scope.maintenanceRole;
  if (policies === 'maintenance' && role === null) {
    throw new Error('scopePolicySql: policies: maintenance needs a scope with maintenanceRole');
  }
  const tables = (options.tables ?? scope.tables).map((table) => {
    if (typeof table !== 'string' || !SCOPE_IDENTIFIER.qualifiedName.test(table)) {
      throw new Error(
        `scopePolicySql: table "${String(table)}" must be a name or schema.name: ${SCOPE_IDENTIFIER.rule}`,
      );
    }
    return normalizeTableName(table);
  });
  if (tables.length === 0) {
    throw new Error('scopePolicySql: the table list is empty');
  }
  return `${tables
    .flatMap((table) =>
      policies === 'maintenance' && role !== null
        ? [maintenancePolicySql(scope, quoteIdentifier(table), quoteIdentifier(role))]
        : scopeTableStatements(scope, table),
    )
    .join(';\n--> statement-breakpoint\n')};\n`;
}
