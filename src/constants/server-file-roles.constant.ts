import { deepFreeze } from '../deep-freeze';

/**
 * Built-in Postgres roles that read data past RLS: a program on the
 * server (`COPY … FROM PROGRAM 'psql …'`) and data files directly. Membership in
 * them for the application role is the same escalation as membership in a role with BYPASSRLS.
 */
export const SERVER_FILE_ROLES = [
  'pg_execute_server_program',
  'pg_read_server_files',
  'pg_write_server_files',
] as const;

deepFreeze(SERVER_FILE_ROLES);
