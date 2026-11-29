import { drizzle } from 'drizzle-orm/node-postgres';
import { pgTable, serial, snakeCase, uuid } from 'drizzle-orm/pg-core';

import { SCOPE_COLUMN_TYPE } from '../../../src/constants/scope-column-type.constant';
import { schemaScopeViolations } from '../../../src/gate/schema-scope-violations';
import { defineProjectScope } from '../../../src/scope/define-project-scope';
import { DRIZZLE_LINE } from '../../../src/testing/drizzle-line';

/**
 * drizzle-orm 1.0 has no database `casing`: the table definition names a column defined without
 * an explicit name (`snakeCase.table`), and `column.name` is the name in SQL. The gate reads that
 * name, does not ask for `casing`, and refuses one that is passed. The 0.45 counterpart is
 * src/gate/schema-scope-violations.drizzle-045.spec.ts.
 */
const scopeOf = (tables: string[]) =>
  defineProjectScope({
    setting: 'app.project_id',
    column: 'project_id',
    columnType: SCOPE_COLUMN_TYPE.uuid,
    tables,
  });

describe('schemaScopeViolations on drizzle-orm 1.0', () => {
  it('this run loads drizzle-orm 1.0', () => {
    expect(DRIZZLE_LINE).toBe('1');
  });

  it('a field without an explicit name is compared by the name the table definition gave it', () => {
    const documents = snakeCase.table('documents', {
      id: serial().primaryKey(),
      projectId: uuid().notNull(),
    });
    const leak = snakeCase.table('leak', { id: serial().primaryKey(), projectId: uuid().notNull() });
    // A plain pgTable keeps the field key: in SQL the column is "projectId", not the scope column.
    const camel = pgTable('camel', { id: serial().primaryKey(), projectId: uuid().notNull() });
    // The same names that drizzle 1.0 writes into SQL (a mock database: no casing to pass).
    expect(drizzle.mock().select().from(leak).toSQL().sql).toBe('select "id", "project_id" from "leak"');
    expect(drizzle.mock().select().from(camel).toSQL().sql).toBe('select "id", "projectId" from "camel"');
    expect(schemaScopeViolations(scopeOf(['documents']), { documents, leak, camel })).toEqual({
      violations: [
        'schema: leak with the column project_id is not in the scope list — the protection does not cover it',
      ],
      tables: ['camel', 'documents', 'leak'],
      scopedTables: ['documents', 'leak'],
      usedNotScoped: [],
    });
  });

  it('a passed casing is a refusal: it would describe a conversion drizzle-orm 1.0 does not make', () => {
    const documents = snakeCase.table('documents', {
      id: serial().primaryKey(),
      projectId: uuid().notNull(),
    });
    expect(() =>
      schemaScopeViolations(scopeOf(['documents']), { documents }, { casing: 'snake_case' }),
    ).toThrow(
      "schemaScopeViolations: casing 'snake_case' is a database option of drizzle-orm 0.45; drizzle-orm 1.0 names the columns in the table definition",
    );
  });
});
