import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import { describeDb } from '../testing/describe-db';
import { createScopeTestDatabase } from '../testing/scope-test-database';
import type { ScopeTestDatabase } from '../testing/scope-test-database.type';
import { readMigrationFiles } from './read-migration-files';

/**
 * A drizzle-kit journal whose `when` does not grow (branches merged, the time
 * corrected by hand): the REAL drizzle-orm migrator on an existing database
 * applies only entries with a `when` greater than the last applied one — and the
 * "fix" is skipped silently. A gate that read all files of the journal
 * would judge a schema that does not exist in the database — so such a journal is a refusal.
 */
describeDb(
  'the drizzle journal: when does not grow — the migrator skips an entry, the gate refuses [PG_TEST_URL required]',
  () => {
    let database: ScopeTestDatabase;
    let dir: string;

    beforeAll(async () => {
      database = await createScopeTestDatabase();
      dir = mkdtempSync(join(tmpdir(), 'project-scope-drizzle-journal-'));
    });
    afterAll(async () => {
      rmSync(dir, { recursive: true, force: true });
      await database?.drop();
    });

    it('the drizzle-orm migrator applies 2 of 3, the view stays without security_invoker; readMigrationFiles is a refusal', async () => {
      const scope = defineProjectScope({
        setting: 'app.project_id',
        column: 'project_id',
        columnType: SCOPE_COLUMN_TYPE.uuid,
        tables: ['documents'],
      });
      mkdirSync(join(dir, 'meta'));
      const journal = (entries: [string, number][]): void =>
        writeFileSync(
          join(dir, 'meta', '_journal.json'),
          JSON.stringify({
            version: '7',
            dialect: 'postgresql',
            entries: entries.map(([tag, when], idx) => ({ idx, version: '7', when, tag, breakpoints: true })),
          }),
        );
      writeFileSync(
        join(dir, '0000_init.sql'),
        `CREATE TABLE documents (id uuid PRIMARY KEY, project_id uuid NOT NULL, body text);\n--> statement-breakpoint\n${scopePolicySql(scope)}`,
      );
      writeFileSync(join(dir, '0001_view.sql'), 'CREATE VIEW documents_v AS SELECT * FROM documents;');
      writeFileSync(
        join(dir, '0002_fix.sql'),
        'CREATE OR REPLACE VIEW documents_v WITH (security_invoker = true) AS SELECT * FROM documents;',
      );
      const db = drizzle({ client: database.app });
      journal([
        ['0000_init', 1000],
        ['0001_view', 3000],
      ]);
      await migrate(db, { migrationsFolder: dir });
      journal([
        ['0000_init', 1000],
        ['0001_view', 3000],
        ['0002_fix', 2000],
      ]);
      await migrate(db, { migrationsFolder: dir });
      const applied = await database.app.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
      );
      const options = await database.app.query<{ options: string | null }>(
        "SELECT reloptions::text AS options FROM pg_class WHERE relname = 'documents_v'",
      );
      expect({ applied: applied.rows[0]?.n, options: options.rows[0]?.options }).toEqual({
        applied: 2,
        options: null,
      });
      expect(() => readMigrationFiles(dir)).toThrow(
        '0001_view.sql, 0002_fix.sql — when 2000 is not greater than 3000 of the previous journal entry',
      );
    });
  },
);
