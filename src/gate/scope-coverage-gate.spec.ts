import { join } from 'node:path';

import { pgMaterializedView, pgTable, serial, text, uuid } from 'drizzle-orm/pg-core';

import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { defineProjectScope } from '../scope/define-project-scope';
import { evaluateScopeCoverage } from './evaluate-scope-coverage';
import { readMigrationFiles } from './read-migration-files';
import { scopeCoverageGate } from './scope-coverage-gate';

const MIGRATIONS = join(__dirname, '..', 'testing', 'coverage-fixture', 'migrations');

const schema = {
  items: pgTable('items', {
    id: serial('id').primaryKey(),
    projectId: uuid('project_id').notNull(),
    body: text('body'),
  }),
  notes: pgTable('notes', { id: serial('id').primaryKey(), projectId: uuid('project_id').notNull() }),
  plain: pgTable('plain', { id: serial('id').primaryKey() }),
};

const scope = defineProjectScope({
  setting: 'app.project_id',
  column: 'project_id',
  columnType: SCOPE_COLUMN_TYPE.uuid,
  tables: ['items', 'notes'],
});

// The gate itself — as the project calls it: two tests, both must be green.
scopeCoverageGate({ scope, schema, migrations: MIGRATIONS, minSchemaTables: 3, minMigrations: 2 });

describe('evaluateScopeCoverage', () => {
  it('the migrations of a drizzle-kit directory — by the journal meta/_journal.json', () => {
    expect(readMigrationFiles(MIGRATIONS).map((file) => file.name)).toEqual([
      '0000_init.sql',
      '0001_notes.sql',
    ]);
    expect(() => readMigrationFiles(join(MIGRATIONS, 'absent'))).toThrow('ENOENT');
  });

  it('the report: the sample and the violations of the schema and the migrations together', () => {
    const narrow = defineProjectScope({
      setting: scope.setting,
      column: scope.column,
      columnType: scope.columnType,
      tables: ['items'],
    });
    const report = evaluateScopeCoverage({ scope: narrow, schema, migrations: MIGRATIONS });
    expect(report).toEqual({
      violations: [
        'schema: notes with the column project_id is not in the scope list — the protection does not cover it',
        'notes: the column project_id exists, but the table is not in the scope list; add it, or, for a table that is read before the scope is known (memberships of a user), name the column otherwise',
      ],
      schemaTables: 3,
      migrations: 2,
      scopedInSchema: ['items', 'notes'],
      scopedInMigrations: ['items', 'notes'],
    });
  });

  it('an empty schema and migrations — the sample is empty: violations of both thresholds', () => {
    expect(evaluateScopeCoverage({ scope, schema: {}, migrations: [] })).toEqual({
      violations: [
        'the sample degenerated: 0 tables in the schema, expected at least 1',
        'the sample degenerated: 0 migrations, expected at least 1',
        'schema: items is in the scope list, but it is not in the schema',
        'schema: notes is in the scope list, but it is not in the schema',
        'items is in the scope list, but the migrations do not create it',
        'notes is in the scope list, but the migrations do not create it',
      ],
      schemaTables: 0,
      migrations: 0,
      scopedInSchema: [],
      scopedInMigrations: [],
    });
  });

  it('minSchemaTables and minMigrations that are not met are violations; met ones are not', () => {
    const judged = (minSchemaTables: number, minMigrations: number) =>
      evaluateScopeCoverage({ scope, schema, migrations: MIGRATIONS, minSchemaTables, minMigrations })
        .violations;
    expect(judged(3, 2)).toEqual([]);
    expect(judged(4, 3)).toEqual([
      'the sample degenerated: 3 tables in the schema, expected at least 4',
      'the sample degenerated: 2 migrations, expected at least 3',
    ]);
    expect(judged(Number.NaN, 2)).toHaveLength(1);
  });

  it('notScoped needed only by the schema (.existing()) is not "extra" for the migrations; an unneeded one is a violation', () => {
    const statsMv = pgMaterializedView('stats_mv', { projectId: uuid('project_id') }).existing();
    const reason = 'the aggregate is read only by the cross-scope access role';
    expect(
      evaluateScopeCoverage({
        scope,
        schema: { ...schema, statsMv },
        migrations: MIGRATIONS,
        notScoped: { stats_mv: reason },
      }).violations,
    ).toEqual([]);
    expect(
      evaluateScopeCoverage({ scope, schema, migrations: MIGRATIONS, notScoped: { stats_mv: reason } })
        .violations,
    ).toEqual(['notScoped.stats_mv: not needed — remove the entry']);
  });

  it('notScoped needed only by the MIGRATIONS is not "extra" for the schema; a short reason is one entry, not one from each gate', () => {
    const migrations = [
      ...readMigrationFiles(MIGRATIONS),
      { name: '0002_copy.sql', sql: 'CREATE TABLE copy AS SELECT * FROM plain;' },
    ];
    const reason = 'a copy of a lookup table without project rows';
    expect(
      evaluateScopeCoverage({ scope, schema, migrations, notScoped: { copy: reason } }).violations,
    ).toEqual([]);
    expect(
      evaluateScopeCoverage({ scope, schema, migrations, notScoped: { copy: '\u200b'.repeat(30) } })
        .violations,
    ).toEqual(['allowance copy: the reason is shorter than 20 characters — explain why']);
  });
});
