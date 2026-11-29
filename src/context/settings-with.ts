import { ROLE_SETTINGS } from '../constants/role-settings.constant';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeTransactionOptions } from '../types/scope-transaction-options.type';

/**
 * The caller's `localSettings` plus its own parameter. A refusal are the parameters that
 * the function itself sets (the context and the reason of the scope), and a change of the transaction role
 * (`ROLE_SETTINGS`). Postgres does not distinguish the case of parameter names —
 * `App.Project_Id` is the same parameter as `app.project_id`.
 */
export function settingsWith(
  caller: string,
  scope: ProjectScope,
  options: ScopeTransactionOptions,
  name: string,
  value: string,
): Readonly<Record<string, string>> {
  const own = options.localSettings ?? {};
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
