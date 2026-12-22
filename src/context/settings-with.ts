import { ROLE_SETTINGS } from '../constants/role-settings.constant';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeTransactionOptions } from '../types/scope-transaction-options.type';

/**
 * The caller's `localSettings` plus its own parameter. A refusal are the parameters that
 * the function itself sets (the context and the reason of the scope), and a change of the transaction role
 * (`ROLE_SETTINGS`). Postgres does not distinguish the case of parameter names —
 * `App.Project_Id` is the same parameter as `app.project_id`.
 *
 * `localSettings` that is not a plain object (a promise, a Map, a class with getters) is a refusal: the spread below
 * would turn it into `{}`, and a setting that a RESTRICTIVE policy reads would silently not be set.
 */
export function settingsWith(
  caller: string,
  scope: ProjectScope,
  options: ScopeTransactionOptions,
  name: string,
  value: string,
): Readonly<Record<string, string>> {
  const own = options.localSettings ?? {};
  const prototype: unknown = typeof own === 'object' ? Object.getPrototypeOf(own) : undefined;
  if (
    typeof own !== 'object' ||
    Symbol.iterator in own ||
    'then' in own ||
    (Object.keys(own).length === 0 && prototype !== null && Object.getPrototypeOf(prototype) !== null)
  ) {
    throw new Error(`${caller}: localSettings must be a plain object { 'prefix.name': 'value' }`);
  }
  const reserved = new Set([scope.setting, scope.reasonSetting, ...ROLE_SETTINGS]);
  for (const key of Object.keys(own)) {
    if (reserved.has(key.trim().toLowerCase())) {
      throw new Error(
        `${caller}: localSettings.${key} — the scope parameter or the transaction role is set by the function itself`,
      );
    }
  }
  return { ...own, [name]: value };
}
