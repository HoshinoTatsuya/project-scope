import { deepFreeze } from '../deep-freeze';

/**
 * C functions of extensions that run SQL given as text. The other C functions of extensions (`crypt`, `max(citext)`,
 * `st_area`) run no query of their own and do not lead anywhere. Regular expressions over whole names.
 */
export const EXTENSION_QUERY_FUNCTIONS = [
  'dblink\\w*',
  'crosstab\\w*',
  'connectby',
  'xpath_table',
  'schedule\\w*',
  'alter_job',
  'st_estimatedextent',
  'st_findextent',
  'pg_background\\w*',
] as const;

deepFreeze(EXTENSION_QUERY_FUNCTIONS);
