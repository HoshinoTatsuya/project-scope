import { deepFreeze } from '../deep-freeze';

/**
 * Built-in functions that run a query or read a relation named by their ARGUMENT, so that a body calling them names
 * everything, like `EXECUTE`. Regular expressions over whole identifiers.
 */
export const QUERY_TEXT_FUNCTIONS = [
  'query_to_xml\\w*',
  'table_to_xml\\w*',
  'schema_to_xml\\w*',
  'database_to_xml\\w*',
  'cursor_to_xml\\w*',
  'ts_stat',
  'ts_rewrite',
] as const;

deepFreeze(QUERY_TEXT_FUNCTIONS);
