import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

import { MIGRATION_LAYOUT } from '../../../src/constants/migration-layout.constant';
import { readMigrationFiles } from '../../../src/gate/read-migration-files';
import { describeDb } from '../../../src/testing/describe-db';
import { createScopeTestDatabase } from '../../../src/testing/scope-test-database';
import type { ScopeTestDatabase } from '../../../src/testing/scope-test-database.type';

/**
 * The REAL drizzle-orm 1.0 migrator on the directory layout. It applies every directory whose
 * name is not recorded yet: on a fresh database in the order the gate reads them, and on an existing
 * database a directory merged later with an OLDER name is applied after the newer ones (0.45 skipped
 * such a migration, src/gate/drizzle-journal.drizzle-045.db.spec.ts). The gate judges the name
 * order, the order of a fresh database; the README names this difference.
 */
describeDb('the drizzle-orm 1.0 migrator and the gate order [PG_TEST_URL required]', () => {
  let database: ScopeTestDatabase;
  let dir: string;

  beforeAll(async () => {
    database = await createScopeTestDatabase();
    dir = mkdtempSync(join(tmpdir(), 'project-scope-drizzle-1-migrations-'));
  });
  afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    await database?.drop();
  });

  it('applies the directories in the gate order; a directory merged later with an older name is applied last', async () => {
    const folder = (name: string, sql: string): void => {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, 'migration.sql'), sql);
    };
    folder('20261115000000_init', 'CREATE TABLE documents (id serial PRIMARY KEY, body text);');
    folder('20261117000000_view', 'CREATE VIEW documents_v AS SELECT * FROM documents;');
    const db = drizzle({ client: database.app });
    await migrate(db, { migrationsFolder: dir });
    const applied = async (): Promise<string[]> =>
      (
        await database.app.query<{ name: string }>(
          'SELECT name FROM drizzle.__drizzle_migrations ORDER BY id',
        )
      ).rows.map((row) => row.name);
    expect(await applied()).toEqual(
      readMigrationFiles(dir, MIGRATION_LAYOUT.drizzle).map((file) =>
        file.name.replace('/migration.sql', ''),
      ),
    );
    folder('20261116000000_later', 'ALTER TABLE documents ADD COLUMN note text;');
    await migrate(db, { migrationsFolder: dir });
    expect(await applied()).toEqual(['20261115000000_init', '20261117000000_view', '20261116000000_later']);
    expect(readMigrationFiles(dir, MIGRATION_LAYOUT.drizzle).map((file) => file.name)).toEqual([
      '20261115000000_init/migration.sql',
      '20261116000000_later/migration.sql',
      '20261117000000_view/migration.sql',
    ]);
  });
});
