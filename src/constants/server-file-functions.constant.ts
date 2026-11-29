import { deepFreeze } from '../deep-freeze';

/**
 * `pg_catalog` functions that read server files (including the data files of
 * tables — by a relative path) past RLS. By default nobody but the superuser has EXECUTE on them;
 * one granted to the application role is an escalation.
 */
export const SERVER_FILE_FUNCTIONS = [
  'pg_read_file',
  'pg_read_binary_file',
  'pg_stat_file',
  'pg_ls_dir',
  'lo_import',
  'lo_export',
] as const;

deepFreeze(SERVER_FILE_FUNCTIONS);
