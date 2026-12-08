import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeConfig } from '../types/scope-config.type';

/**
 * A scope as the `scope.json` object: one description for the code and the CLI. A project that
 * defines the scope in TypeScript keeps the file honest with one assertion in its suite:
 * `expect(readScopeConfig(readFileSync('scope.json', 'utf8'))).toEqual(scope)`, or writes the file
 * from this function.
 */
export function scopeConfig(scope: ProjectScope): ScopeConfig {
  return {
    version: 1,
    setting: scope.setting,
    column: scope.column,
    columnType: scope.columnType,
    tables: [...scope.tables],
    ...(scope.maintenanceRole === null ? {} : { maintenanceRole: scope.maintenanceRole }),
  };
}
