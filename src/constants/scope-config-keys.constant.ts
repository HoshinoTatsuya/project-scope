import { deepFreeze } from '../deep-freeze';

/** The keys of `scope.json` (`ScopeConfig`): any other key is a refusal, a typo must not drop a setting silently. */
export const SCOPE_CONFIG_KEYS = {
  required: ['version', 'setting', 'column', 'columnType', 'tables'],
  optional: ['maintenanceRole'],
} as const;

deepFreeze(SCOPE_CONFIG_KEYS);
