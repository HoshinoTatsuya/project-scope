import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readMigrationFiles as readMigrationFilesOfDrizzle } from 'drizzle-orm/migrator';
import { MIGRATION_LAYOUT } from '../constants/migration-layout.constant';
import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { defineProjectScope } from '../scope/define-project-scope';
import type { MigrationFile } from '../types/migration-file.type';
import { migrationScopeViolations } from './migration-scope-violations';
import { readMigrationFiles } from './read-migration-files';

/** A migrations directory in a temporary folder: path → text. */
const withDirectory = <T>(files: Record<string, string>, read: (dir: string) => T): T => {
  const dir = mkdtempSync(join(tmpdir(), 'project-scope-migrations-'));
  try {
    for (const [path, sql] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), sql);
    }
    return read(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** A drizzle-kit journal: `when` grows, as drizzle-kit writes it (the creation time of the migration). */
const journal = (...tags: string[]): string =>
  JSON.stringify({
    version: '7',
    dialect: 'postgresql',
    entries: tags.map((tag, idx) => ({ idx, version: '7', when: 1_794_700_000_000 + idx * 1000, tag })),
  });

const names = (dir: string, layout?: Parameters<typeof readMigrationFiles>[1]): string[] =>
  readMigrationFiles(dir, layout).map((file) => file.name);

describe('readMigrationFiles: the composition and the order as in the layout tool', () => {
  it('drizzle with a journal: the composition and the order come from the journal; a file outside the journal or a missing one is a refusal', () => {
    withDirectory(
      {
        'meta/_journal.json': journal('0010_b', '0002_a'),
        '0002_a.sql': 'SELECT 2;',
        '0010_b.sql': 'SELECT 10;',
      },
      (dir) => expect(names(dir)).toEqual(['0010_b.sql', '0002_a.sql']),
    );
    withDirectory(
      { 'meta/_journal.json': journal('0000_a'), '0000_a.sql': 'SELECT 1;', '0001_manual.sql': 'SELECT 2;' },
      (dir) => expect(() => names(dir)).toThrow('0001_manual.sql — is not in meta/_journal.json'),
    );
    withDirectory(
      { 'meta/_journal.json': journal('0000_a', '0001_gone'), '0000_a.sql': 'SELECT 1;' },
      (dir) => expect(() => names(dir)).toThrow('0001_gone.sql — is in the journal, but there is no file'),
    );
  });

  it('drizzle: when in the journal must strictly grow and be a number — drizzle-orm on an existing database skips an entry with a when not greater than the last one', () => {
    const entries = (...whens: unknown[]): string =>
      JSON.stringify({
        version: '7',
        dialect: 'postgresql',
        entries: whens.map((when, idx) => ({ idx, version: '7', when, tag: `000${idx}_m` })),
      });
    const files = { '0000_m.sql': 'SELECT 0;', '0001_m.sql': 'SELECT 1;', '0002_m.sql': 'SELECT 2;' };
    withDirectory({ ...files, 'meta/_journal.json': entries(1000, 3000, 2000) }, (dir) =>
      expect(() => names(dir)).toThrow(
        '0001_m.sql, 0002_m.sql — when 2000 is not greater than 3000 of the previous journal entry',
      ),
    );
    withDirectory({ ...files, 'meta/_journal.json': entries(1000, 2000, 2000) }, (dir) =>
      expect(() => names(dir)).toThrow('when 2000 is not greater than 2000'),
    );
    withDirectory({ ...files, 'meta/_journal.json': entries(1000, '2000', 3000) }, (dir) =>
      expect(() => names(dir)).toThrow('0001_m.sql — the journal has no number when'),
    );
    withDirectory({ ...files, 'meta/_journal.json': entries(1000, 2000, 3000) }, (dir) =>
      expect(names(dir)).toEqual(['0000_m.sql', '0001_m.sql', '0002_m.sql']),
    );
  });

  it('a drizzle journal with a BOM or not JSON is a refusal with a reason (as drizzle-orm, which refuses on it too), not a raw SyntaxError', () => {
    for (const [text, why] of [
      [`\ufeff${journal('0000_a')}`, /BOM.*drizzle-orm refuses on it/],
      ['{"entries": [', /meta\/_journal\.json — not JSON/],
    ] as const) {
      withDirectory({ 'meta/_journal.json': text, '0000_a.sql': 'SELECT 1;' }, (dir) => {
        expect(() => names(dir)).toThrow(why);
        // The tool itself refuses on the same journal: the gate does not accept what drizzle-orm will not apply.
        expect(() => readMigrationFilesOfDrizzle({ migrationsFolder: dir })).toThrow(SyntaxError);
      });
    }
    // A twin: the same journal without a BOM is read.
    withDirectory({ 'meta/_journal.json': journal('0000_a'), '0000_a.sql': 'SELECT 1;' }, (dir) => {
      expect(names(dir)).toEqual(['0000_a.sql']);
      expect(readMigrationFilesOfDrizzle({ migrationsFolder: dir })).toHaveLength(1);
    });
  });

  it('a layout that does not exist (bypassing the types) is a refusal, not a branch of another tool', () => {
    withDirectory({ '1_init.sql': '-- migrate:up\nSELECT 1;\n' }, (dir) =>
      expect(() => names(dir, 'sqitch' as never)).toThrow(`the layout of ${dir} is not determined`),
    );
  });

  it('a symbolic link to a directory is a gate refusal, not a raw ELOOP; a link to a file is read', () => {
    withDirectory({ 'V1__init.sql': 'SELECT 1;' }, (dir) => {
      symlinkSync(join(dir, 'V1__init.sql'), join(dir, 'V2__again.sql'));
      expect(names(dir, MIGRATION_LAYOUT.flyway)).toEqual(['V1__init.sql', 'V2__again.sql']);
      symlinkSync(dir, join(dir, 'loop'));
      expect(() => names(dir, MIGRATION_LAYOUT.flyway)).toThrow('loop — a symbolic link to a directory');
    });
  });

  it('drizzle without a journal: the directories <time>_name/migration.sql by name; an extra .sql is a refusal', () => {
    withDirectory(
      { '20261116000000_b/migration.sql': 'SELECT 2;', '20261115000000_a/migration.sql': 'SELECT 1;' },
      (dir) =>
        expect(names(dir, MIGRATION_LAYOUT.drizzle)).toEqual([
          '20261115000000_a/migration.sql',
          '20261116000000_b/migration.sql',
        ]),
    );
    withDirectory({ '20261115000000_a/migration.sql': 'SELECT 1;', 'loose.sql': 'SELECT 2;' }, (dir) =>
      expect(() => names(dir, MIGRATION_LAYOUT.drizzle)).toThrow('loose.sql'),
    );
  });

  it('no layout and no journal is a refusal, not a string sort', () => {
    withDirectory({ 'V10__b.sql': 'SELECT 10;', 'V2__a.sql': 'SELECT 2;' }, (dir) =>
      expect(() => names(dir)).toThrow('layout'),
    );
  });

  it('Flyway: versions as numbers (V2 < V10, 1.9 < 1.10), R__ last, U (undo) is not applied, a foreign name is a refusal', () => {
    const files = {
      'V10__protect.sql': 'SELECT 10;',
      'V1__init.sql': 'SELECT 1;',
      'V2__notes.sql': 'SELECT 2;',
      'sql/V1.10__minor.sql': 'SELECT 1.10;',
      'V1.9__minor.sql': 'SELECT 1.9;',
      'R__views.sql': 'SELECT 0;',
      'U2__undo.sql': 'DROP TABLE notes;',
      'notes.txt': 'not a migration',
    };
    withDirectory(files, (dir) =>
      expect(names(dir, MIGRATION_LAYOUT.flyway)).toEqual([
        'V1__init.sql',
        'V1.9__minor.sql',
        'sql/V1.10__minor.sql',
        'V2__notes.sql',
        'V10__protect.sql',
        'R__views.sql',
      ]),
    );
    withDirectory({ ...files, 'fix.sql': 'SELECT 1;' }, (dir) =>
      expect(() => names(dir, MIGRATION_LAYOUT.flyway)).toThrow('fix.sql — the name is not by the layout'),
    );
  });

  it('golang-migrate: *.up.sql by number, *.down.sql is not applied', () => {
    withDirectory(
      {
        '10_noop.up.sql': 'SELECT 10;',
        '10_noop.down.sql': 'ALTER TABLE items NO FORCE ROW LEVEL SECURITY;',
        '2_init.up.sql': 'SELECT 2;',
        '2_init.down.sql': 'DROP TABLE items;',
      },
      (dir) =>
        expect(names(dir, MIGRATION_LAYOUT.golangMigrate)).toEqual(['2_init.up.sql', '10_noop.up.sql']),
    );
  });

  it('dbmate: by the file name as a string (as dbmate 2.38.1), only the migrate:up section; without the marker or with statements before it — a refusal', () => {
    withDirectory(
      {
        '20261116000000_init.sql':
          '-- migrate:up\nCREATE TABLE items (id int);\n\n-- migrate:down\nDROP TABLE items;\n',
        '9_first.sql': '-- a comment\n\n-- migrate:up transaction:false\nSELECT 1;\n',
      },
      (dir) =>
        expect(readMigrationFiles(dir, MIGRATION_LAYOUT.dbmate)).toEqual([
          { name: '20261116000000_init.sql', sql: '\nCREATE TABLE items (id int);\n\n' },
          { name: '9_first.sql', sql: '\nSELECT 1;\n' },
        ]),
    );
    withDirectory({ '1_a.sql': 'ALTER TABLE items DISABLE ROW LEVEL SECURITY;\n' }, (dir) =>
      expect(() => names(dir, MIGRATION_LAYOUT.dbmate)).toThrow('1_a.sql — no line "-- migrate:up"'),
    );
    withDirectory({ '1_a.sql': 'SELECT 1;\n-- migrate:up\nSELECT 2;\n' }, (dir) =>
      expect(() => names(dir, MIGRATION_LAYOUT.dbmate)).toThrow(
        '1_a.sql — statements before "-- migrate:up"',
      ),
    );
  });

  it('the output of the real drizzle-kit 0.31.10: the transition of the cross-scope access policy by ALTER POLICY and its DROP … CASCADE', () => {
    const fixture = join(__dirname, '..', 'testing', 'drizzle-kit-fixture');
    const files = readMigrationFiles(fixture);
    expect(files.map((file) => file.name)).toEqual([
      '0000_init.sql',
      '0001_maintenance.sql',
      '0002_drop_maintenance.sql',
    ]);
    const scope = defineProjectScope({
      setting: 'app.project_id',
      column: 'project_id',
      columnType: SCOPE_COLUMN_TYPE.uuid,
      tables: ['items'],
      maintenanceRole: 'app_maintenance',
    });
    // drizzle-kit does not write FORCE: it is added to the same migration by hand (README).
    const [init, alter, drop] = files.map((file) =>
      file.name === '0000_init.sql'
        ? {
            ...file,
            sql: `${file.sql}\n--> statement-breakpoint\nALTER TABLE "items" FORCE ROW LEVEL SECURITY;`,
          }
        : file,
    ) as [MigrationFile, MigrationFile, MigrationFile];
    // Migration 0.1.0: the cross-scope access policy USING (true) is a violation until it is changed.
    expect(migrationScopeViolations(scope, [init]).violations).toEqual([
      '0000_init.sql: the policy scope_app_project_id_maintenance on items is not the one the package builds — the cross-scope access role sees all rows only without a scope context',
    ]);
    expect(migrationScopeViolations(scope, [init, alter]).violations).toEqual([]);
    // DROP POLICY … CASCADE removes the policy: for a scope without a cross-scope access role it is foreign while it exists.
    const withoutRole = defineProjectScope({
      setting: scope.setting,
      column: scope.column,
      columnType: scope.columnType,
      tables: ['items'],
    });
    expect(migrationScopeViolations(withoutRole, [init, alter]).violations).toEqual([
      '0001_maintenance.sql: the permissive policy scope_app_project_id_maintenance on items — it is combined with the scope policy through OR and widens access',
    ]);
    expect(migrationScopeViolations(withoutRole, [init, alter, drop]).violations).toEqual([]);
  });
});
