import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeTransactionOptions } from '../types/scope-transaction-options.type';

/**
 * Own parameters that pg-runtime resets to the session default
 * at the end of the outermost scope work (`resetAppSettings`, pg-runtime ≥ 0.7.1):
 * the caller's parameters plus the context and the reason of the scope. The reset also goes under
 * `transactionPooler` — pg-runtime sends it itself, past the text filter that
 * rejects the same form from the work. This is the only thing that removes a value
 * left by the work bypassing the filter (`EXECUTE` in DO, a function): the pg-runtime state
 * check does not see own parameters.
 */
export function scopeAppSettings(scope: ProjectScope, options: ScopeTransactionOptions): readonly string[] {
  return [...(options.resetAppSettings ?? []), scope.setting, scope.reasonSetting];
}
