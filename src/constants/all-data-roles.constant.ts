import { deepFreeze } from '../deep-freeze';

/**
 * Built-in roles whose members read every table and catalog. The policies apply to them, but `pg_statistic` has none:
 * it holds the most common values and the histogram bounds of every column, of all scopes.
 */
export const ALL_DATA_ROLES = ['pg_read_all_data'] as const;

deepFreeze(ALL_DATA_ROLES);
