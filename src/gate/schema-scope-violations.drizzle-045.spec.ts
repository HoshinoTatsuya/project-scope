import { drizzle } from 'drizzle-orm/node-postgres';
import { pgTable, serial, uuid } from 'drizzle-orm/pg-core';

import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { defineProjectScope } from '../scope/define-project-scope';
import { DRIZZLE_LINE } from '../testing/drizzle-line';
import { schemaScopeViolations } from './schema-scope-violations';

/**
 * The database `casing` of drizzle-orm 0.45 (`drizzle({ client, casing })`): 1.0 has none, so the
 * 1.0 run leaves this file out (`*.drizzle-045.*`); its counterpart is
 * test-deps/drizzle-1/specs/schema-scope-violations.drizzle-1.spec.ts.
 */
const scopeOf = (tables: string[]) =>
  defineProjectScope({
    setting: 'app.project_id',
    column: 'project_id',
    columnType: SCOPE_COLUMN_TYPE.uuid,
    tables,
  });

describe('schemaScopeViolations on drizzle-orm 0.45', () => {
  it('this run loads drizzle-orm 0.45', () => {
    expect(DRIZZLE_LINE).toBe('0.45');
  });

  it('the database casing: a field without an explicit name is compared by the name that goes into SQL', () => {
    const documents = pgTable('documents', { id: serial().primaryKey(), projectId: uuid().notNull() });
    const leak = pgTable('leak', { id: serial().primaryKey(), projectId: uuid().notNull() });
    // The same name that drizzle with this casing writes into SQL.
    expect(drizzle.mock({ casing: 'snake_case' }).select().from(leak).toSQL().sql).toBe(
      'select "id", "project_id" from "leak"',
    );
    expect(
      schemaScopeViolations(scopeOf(['documents']), { documents, leak }, { casing: 'snake_case' }),
    ).toEqual({
      violations: [
        'schema: leak with the column project_id is not in the scope list — the protection does not cover it',
      ],
      tables: ['documents', 'leak'],
      scopedTables: ['documents', 'leak'],
      usedNotScoped: [],
    });
    // Without casing the name in the database is the field key; but the gate does not keep silent that casing decides it.
    expect(schemaScopeViolations(scopeOf(['documents']), { documents }).violations).toEqual([
      'schema: documents is in the scope list, but it has no column project_id',
      'schema: the field projectId without an explicit name becomes the column project_id in the database only with the drizzle database casing; pass casing to the gate (or set the column name explicitly)',
    ]);
    // A camelCase database: the scope column in the database is projectId, not project_id.
    const camel = pgTable('camel', { id: serial().primaryKey(), project_id: uuid().notNull() });
    expect(
      schemaScopeViolations(scopeOf(['documents']), { documents, camel }, { casing: 'camelCase' })
        .scopedTables,
    ).toEqual([]);
  });
});
