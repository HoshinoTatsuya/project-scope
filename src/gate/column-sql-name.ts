import { toCamelCase, toSnakeCase } from 'drizzle-orm/casing';
import type { PgColumn } from 'drizzle-orm/pg-core';

import type { SchemaScopeOptions } from '../types/schema-scope-options.type';
import { databaseCasingExists } from './database-casing-exists';

/**
 * The name of a drizzle column in SQL. A column with an explicit name, and any column of
 * drizzle-orm 1.0 (the table definition applied its casing), goes into SQL as `column.name`.
 * A column of 0.45 defined without a name (`keyAsName`) goes in as the field key converted by
 * the database `casing`, exactly as 0.45's `CasingCache.getColumnCasing` converts it.
 */
export function columnSqlName(column: PgColumn, casing: SchemaScopeOptions['casing']): string {
  if (!column.keyAsName || !databaseCasingExists()) {
    return column.name;
  }
  if (casing === 'snake_case') {
    return toSnakeCase(column.name);
  }
  if (casing === 'camelCase') {
    return toCamelCase(column.name);
  }
  return column.name;
}
