import { deepFreeze } from '../deep-freeze';

/**
 * The forms of names that the package inserts into SQL. A table, a column and a role are a plain
 * identifier WITHOUT quotes and dots in the name itself, in any case: in SQL they
 * always go in quotes, and the name in the list is exactly the name in the database (`"Document"`,
 * `"projectId"` in Prisma). A parameter is lower case only: Postgres does not distinguish the case
 * of parameter names. The length is the identifier limit (63 bytes).
 */
export const SCOPE_IDENTIFIER = {
  name: /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/,
  qualifiedName: /^(?:[A-Za-z_][A-Za-z0-9_$]{0,62}\.)?[A-Za-z_][A-Za-z0-9_$]{0,62}$/,
  setting: /^[a-z_][a-z0-9_$]*\.[a-z_][a-z0-9_$]*$/,
  maxLength: 63,
  /** `name` in words, for refusal texts. */
  rule: 'letters, digits, _ and $ in any case, not starting with a digit or $, up to 63 characters',
} as const;

deepFreeze(SCOPE_IDENTIFIER);
