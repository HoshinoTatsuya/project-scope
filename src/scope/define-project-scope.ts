import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { SCOPE_DERIVED_KEYS } from '../constants/scope-derived-keys.constant';
import { SCOPE_IDENTIFIER } from '../constants/scope-identifier.constant';
import { deepFreeze } from '../deep-freeze';
import type { ProjectScope } from '../types/project-scope.type';
import type { ProjectScopeOptions } from '../types/project-scope-options.type';
import type { ScopeColumnType } from '../types/scope-column-type.type';
import { normalizeTableName } from './normalize-table-name';
import { refuseUnknownKeys } from './refuse-unknown-keys';

/**
 * The scope description: the context parameter, the column, its type and the tables. From it
 * the policies (`scopePolicySql`), the context (`withScope`), the startup check
 * (`assertScopeReady`) and the gate (`scopeCoverageGate`) are built — one description for
 * all four, so that they do not drift apart.
 *
 * Everything that goes into SQL is checked here: the names are plain identifiers in any
 * case (`SCOPE_IDENTIFIER`), the parameter is `prefix.name` in lower case. An empty table list and a repeated
 * table are a refusal, and so is a `maintenanceRole` that is not a role for the server: `public` means EVERY role
 * even in quotes, and the cross-scope access policy would show all rows to everyone without a context.
 */
export function defineProjectScope<C extends ScopeColumnType>(
  options: ProjectScopeOptions<C>,
): ProjectScope<C> {
  const fail = (message: string): never => {
    throw new Error(`defineProjectScope: ${message}`);
  };
  refuseUnknownKeys('defineProjectScope', options, [
    'setting',
    'column',
    'columnType',
    'tables',
    'maintenanceRole',
    ...SCOPE_DERIVED_KEYS,
  ]);
  if (typeof options.setting !== 'string' || !SCOPE_IDENTIFIER.setting.test(options.setting)) {
    fail(`setting "${String(options.setting)}" must be prefix.name in lower case (app.project_id)`);
  }
  if (typeof options.column !== 'string' || !SCOPE_IDENTIFIER.name.test(options.column)) {
    fail(`column "${String(options.column)}" must be ${SCOPE_IDENTIFIER.rule}`);
  }
  if (!Object.values<string>(SCOPE_COLUMN_TYPE).includes(options.columnType)) {
    fail(`columnType — ${Object.values(SCOPE_COLUMN_TYPE).join(' | ')}`);
  }
  if (!Array.isArray(options.tables) || options.tables.length === 0) {
    fail('tables is empty — a scope without tables protects nothing');
  }
  const tables = options.tables.map((table) => {
    if (typeof table !== 'string' || !SCOPE_IDENTIFIER.qualifiedName.test(table)) {
      fail(`table "${String(table)}" must be name or schema.name, each ${SCOPE_IDENTIFIER.rule}`);
    }
    return normalizeTableName(table);
  });
  const repeated = tables.filter((table, index) => tables.indexOf(table) !== index);
  if (repeated.length > 0) {
    fail(`table repeated: ${[...new Set(repeated)].join(', ')}`);
  }
  const maintenanceRole = options.maintenanceRole ?? null;
  if (maintenanceRole !== null && !SCOPE_IDENTIFIER.name.test(maintenanceRole)) {
    fail(`maintenanceRole "${String(maintenanceRole)}" must be ${SCOPE_IDENTIFIER.rule}`);
  }
  if (maintenanceRole !== null && ['public', 'none'].includes(maintenanceRole.toLowerCase())) {
    fail(
      `maintenanceRole "${maintenanceRole}" is not a role: PUBLIC means every role, and all of them would see all rows without a context`,
    );
  }
  const policyName = `scope_${options.setting.replace('.', '_')}`;
  const maintenancePolicyName = `${policyName}_maintenance`;
  // Names derived from setting must not coincide with the derived names of another
  // scope: the policy `app.x_maintenance` would be named like the cross-scope access policy
  // of the scope `app.x`, the parameter `app.x_cross_reason` like its reason.
  if (policyName.endsWith('_maintenance') || options.setting.endsWith('_cross_reason')) {
    fail(
      `setting "${options.setting}" ends with _maintenance or _cross_reason — these are the derived names of another scope`,
    );
  }
  if (maintenancePolicyName.length > SCOPE_IDENTIFIER.maxLength) {
    fail(
      `policy name "${maintenancePolicyName}" is longer than ${SCOPE_IDENTIFIER.maxLength}: shorten setting`,
    );
  }
  const scope: ProjectScope<C> = {
    setting: options.setting,
    column: options.column,
    columnType: options.columnType,
    tables: [...tables].sort(),
    maintenanceRole,
    policyName,
    maintenancePolicyName,
    reasonSetting: `${options.setting}_cross_reason`,
  };
  for (const key of SCOPE_DERIVED_KEYS) {
    const given = (options as Partial<ProjectScope>)[key];
    if (given !== undefined && given !== scope[key]) {
      fail(`${key} is derived from setting (${scope[key]}) and cannot be chosen`);
    }
  }
  deepFreeze(scope);
  return scope;
}
