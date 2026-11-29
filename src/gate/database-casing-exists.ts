import * as drizzleCasing from 'drizzle-orm/casing';

/**
 * Whether the installed drizzle-orm line has a DATABASE `casing`, the one place where the lines
 * name a column defined without an explicit name (`projectId: uuid()`) differently:
 * - 0.45: `drizzle({ client, casing })` converts the field key when it writes SQL (its
 *   `CasingCache`); the column itself keeps the field key in `name`;
 * - 1.0: there is no database casing (`DrizzlePgConfig` has no `casing`); the table definition
 *   converts the key (`snakeCase.table(...)`, `camelCase.table(...)`), so `column.name` already is
 *   the name that goes into SQL.
 *
 * Detected by the module itself (0.45 exports `CasingCache` from `drizzle-orm/casing`, 1.0 does
 * not), not by a version string.
 */
export function databaseCasingExists(): boolean {
  return Object.hasOwn(drizzleCasing, 'CasingCache');
}
