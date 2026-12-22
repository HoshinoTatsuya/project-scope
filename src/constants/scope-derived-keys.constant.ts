import { deepFreeze } from '../deep-freeze';

/** The keys of a ready scope that are not options: `defineProjectScope({ ...scope, tables })` is allowed. */
export const SCOPE_DERIVED_KEYS = ['policyName', 'maintenancePolicyName', 'reasonSetting'] as const;

deepFreeze(SCOPE_DERIVED_KEYS);
