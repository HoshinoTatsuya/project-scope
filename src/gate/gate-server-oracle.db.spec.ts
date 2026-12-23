import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import { describeDb } from '../testing/describe-db';
import { createScopeTestDatabase } from '../testing/scope-test-database';
import type { ScopeTestDatabase } from '../testing/scope-test-database.type';
import { generatedConstraintName } from './generated-constraint-name';
import { migrationScopeViolations } from './migration-scope-violations';
import { splitSqlStatements } from './split-sql-statements';

/**
 * What the migration gate reads about statement boundaries and partitions — whether the
 * server does the same. Each check executes the same text that the gate parses on
 * a real Postgres: a parser that diverges from the server would judge something other than what
 * gets applied.
 */
describeDb(
  'the migration gate against the server: BEGIN ATOMIC bodies and partitions [PG_TEST_URL required]',
  () => {
    let database: ScopeTestDatabase;

    beforeAll(async () => {
      database = await createScopeTestDatabase();
    });
    afterAll(async () => {
      await database?.drop();
    });

    const run = (sql: string) => database.app.query(sql);

    it('the server executes a BEGIN ATOMIC … END body as one statement — as many statements as the parser sees', async () => {
      const sql = `
      CREATE TABLE oracle_items (id int, project_id uuid);
      CREATE FUNCTION oracle_f() RETURNS bigint LANGUAGE sql SECURITY DEFINER
      BEGIN ATOMIC
        SELECT 1;
        SELECT CASE WHEN true THEN count(*) END FROM oracle_items;
      END;
      CREATE OR REPLACE PROCEDURE oracle_p() BEGIN ATOMIC DELETE FROM oracle_items; END;
      CREATE FUNCTION begin() RETURNS int LANGUAGE sql RETURN 1;
      CREATE TYPE atomic AS (x int);
      CREATE FUNCTION oracle_k(begin atomic) RETURNS int LANGUAGE sql RETURN 1;
      CREATE TABLE oracle_after (id int);
    `;
      expect(splitSqlStatements(sql)).toHaveLength(7);
      // Each statement of the parser is a whole statement of the server: it is executed one by one.
      for (const statement of splitSqlStatements(sql)) {
        await run(statement.text);
      }
      const { rows } = await run(
        `SELECT (SELECT count(*)::int FROM pg_proc WHERE proname IN ('oracle_f', 'oracle_p', 'begin', 'oracle_k')) AS routines,
              to_regclass('oracle_after') IS NOT NULL AS after`,
      );
      expect(rows[0]).toEqual({ routines: 4, after: true });
    });

    it('a foreign key added after FORCE by the owner is marked valid over rows that violate it; between NO FORCE and FORCE it is refused', async () => {
      const scope = defineProjectScope({
        setting: 'app.project_id',
        column: 'project_id',
        columnType: SCOPE_COLUMN_TYPE.uuid,
        tables: ['oracle_docs', 'oracle_notes'],
      });
      const created = `
      CREATE TABLE oracle_docs (id int, project_id uuid NOT NULL, PRIMARY KEY (project_id, id));
      CREATE TABLE oracle_notes (id int, project_id uuid NOT NULL, doc_id int);
      INSERT INTO oracle_docs VALUES (1, '11111111-1111-4111-8111-111111111111');
      INSERT INTO oracle_notes VALUES (1, '22222222-2222-4222-8222-222222222222', 1);
      ${scopePolicySql(scope)}`;
      const key =
        'ALTER TABLE oracle_notes ADD CONSTRAINT oracle_key FOREIGN KEY (project_id, doc_id) REFERENCES oracle_docs';
      const noForce = ['oracle_notes', 'oracle_docs'].map(
        (table) => `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY;`,
      );
      const force = noForce.map((sql) => sql.replace('NO FORCE', 'FORCE'));
      const later = (sql: string): readonly string[] =>
        migrationScopeViolations(scope, [
          { name: '0000_m.sql', sql: created },
          { name: '0001_m.sql', sql },
        ]).violations;
      const keyState = async () => {
        const { rows } = await run(
          "SELECT convalidated AS valid FROM pg_constraint WHERE conname = 'oracle_key'",
        );
        return rows;
      };
      await run(created);
      const silent = [
        key,
        `${key} NOT VALID; ALTER TABLE oracle_notes VALIDATE CONSTRAINT oracle_key`,
        `ALTER TABLE oracle_notes NO FORCE ROW LEVEL SECURITY, ${key.slice('ALTER TABLE oracle_notes '.length)}, FORCE ROW LEVEL SECURITY`,
      ];
      for (const sql of silent) {
        await run(sql);
        expect(await keyState()).toEqual([{ valid: true }]);
        expect(later(sql)).toHaveLength(1);
        await run('ALTER TABLE oracle_notes DROP CONSTRAINT oracle_key');
      }
      const lifted = [...noForce, `${key};`, ...force].join('\n');
      // One simple query is one transaction: the refusal puts FORCE back too.
      await expect(run(lifted)).rejects.toMatchObject({ code: '23503' });
      expect(await keyState()).toEqual([]);
      expect(later(lifted)).toEqual([]);
      await database.admin.query('DELETE FROM oracle_notes');
      await run(lifted);
      expect(await keyState()).toEqual([{ valid: true }]);
    });

    it('partitions on the server: RENAME and SET SCHEMA keep a partition a partition; DETACH makes it standalone; DROP of the parent takes the partitions away; ALTER TABLE renames a view', async () => {
      await run(`
      CREATE SCHEMA oracle_archive;
      CREATE TABLE oracle_parent (id int, project_id uuid NOT NULL) PARTITION BY HASH (project_id);
      CREATE TABLE oracle_p0 PARTITION OF oracle_parent FOR VALUES WITH (MODULUS 2, REMAINDER 0);
      CREATE TABLE oracle_p1 PARTITION OF oracle_parent FOR VALUES WITH (MODULUS 2, REMAINDER 1);
      ALTER TABLE oracle_p0 RENAME TO oracle_part0;
      ALTER TABLE oracle_part0 SET SCHEMA oracle_archive;
      ALTER TABLE oracle_parent RENAME TO oracle_parent2;
      CREATE VIEW oracle_v AS SELECT 1 AS x;
      ALTER TABLE oracle_v RENAME TO oracle_view;
    `);
      const parentOf = async (child: string): Promise<string | null> =>
        (
          await run(
            `SELECT (SELECT inhparent::regclass::text FROM pg_inherits WHERE inhrelid = to_regclass('${child}')) AS parent`,
          )
        ).rows[0]?.parent ?? null;
      expect(await parentOf('oracle_archive.oracle_part0')).toBe('oracle_parent2');
      await run('ALTER TABLE oracle_parent2 DETACH PARTITION oracle_archive.oracle_part0');
      expect(await parentOf('oracle_archive.oracle_part0')).toBeNull();
      await run('DROP TABLE oracle_parent2');
      const { rows } = await run(
        `SELECT to_regclass('oracle_p1') IS NULL AS p1_dropped,
              to_regclass('oracle_archive.oracle_part0') IS NOT NULL AS detached_kept,
              (SELECT relkind::text FROM pg_class WHERE oid = to_regclass('oracle_view')) AS view_kind`,
      );
      expect(rows[0]).toEqual({ p1_dropped: true, detached_kept: true, view_kind: 'v' });
    });

    it('the lexer: CR ends a comment, letters above ASCII, a non-ASCII dollar tag, the database in a name, SET SCHEMA', async () => {
      const name = (await run('SELECT current_database() AS name')).rows[0]?.name as string;
      await run(`-- a note\rCREATE TABLE \u00e9coles (id int); CREATE TABLE \u00c9COLES (id int);`);
      await run(`DO $\u00e9$ BEGIN PERFORM 1; END $\u00e9$`);
      await run(`CREATE TABLE "${name}".public.oracle_three (id int)`);
      const { rows } = await run(
        `SELECT (SELECT count(*)::int FROM pg_class WHERE relname IN ('\u00e9coles', '\u00c9coles')) AS letters,
                to_regclass('oracle_three') IS NOT NULL AS three`,
      );
      expect(rows[0]).toEqual({ letters: 2, three: true });
      expect(
        ((await run(`SET SCHEMA 'pg_catalog'; SHOW search_path;`)) as unknown as { rows: unknown[] }[])[1]
          ?.rows,
      ).toEqual([{ search_path: 'pg_catalog' }]);
      await run('RESET search_path');
    });

    it('what later statements do: a column added to the parent, a policy and a key dropped with a column, views dropped by CASCADE, ALTER on a view and a routine, overloads', async () => {
      await run(`
        CREATE TABLE oracle_a (id int PRIMARY KEY, k int, at date);
        CREATE TABLE oracle_a_child () INHERITS (oracle_a);
        ALTER TABLE oracle_a ADD COLUMN project_id uuid;
        CREATE POLICY oracle_policy ON oracle_a USING (project_id IS NOT NULL);
        ALTER TABLE oracle_a DROP COLUMN project_id CASCADE;
        CREATE TABLE oracle_b (id int, a_id int REFERENCES oracle_a);
        ALTER TABLE oracle_b DROP COLUMN a_id;
        CREATE VIEW oracle_av WITH (security_invoker = true) AS SELECT id FROM oracle_a;
        ALTER TABLE oracle_av RESET (security_invoker);
        CREATE VIEW oracle_avv AS SELECT id FROM oracle_av;
        CREATE TABLE oracle_ctas (x) AS SELECT 1 AS id, 2 AS project_id;
        CREATE FUNCTION oracle_o(q text) RETURNS int LANGUAGE sql AS 'SELECT 1';
        CREATE FUNCTION oracle_o(q int) RETURNS int LANGUAGE sql AS 'SELECT 1';
        ALTER ROUTINE oracle_o(text) SECURITY DEFINER;
        DROP FUNCTION oracle_o(int);
      `);
      const facts = async () =>
        (
          await run(`SELECT
            (SELECT count(*)::int FROM pg_policy WHERE polname = 'oracle_policy') AS policies,
            (SELECT count(*)::int FROM pg_constraint WHERE conrelid = 'oracle_b'::regclass AND contype = 'f') AS keys,
            (SELECT reloptions FROM pg_class WHERE oid = to_regclass('oracle_av')) AS options,
            (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'oracle_ctas'::regclass AND attnum > 0) AS ctas,
            (SELECT array_agg(prosecdef) FROM pg_proc WHERE proname = 'oracle_o') AS definers,
            to_regclass('oracle_avv') IS NULL AS outer_dropped`)
        ).rows[0];
      expect(await facts()).toEqual({
        policies: 0,
        keys: 0,
        options: null,
        ctas: ['x', 'project_id'],
        definers: [true],
        outer_dropped: false,
      });
      await run('DROP TABLE oracle_a CASCADE');
      expect(await facts()).toMatchObject({ outer_dropped: true });
    });

    it('the policies as the server prints them (pg_dump, drizzle-kit pull) are the ones the package builds, for every column type', async () => {
      const names = ['project_id', 'user', 'Org'];
      for (const columnType of Object.values(SCOPE_COLUMN_TYPE)) {
        for (const column of names) {
          const scope = defineProjectScope({
            setting: 'app.project_id',
            column,
            columnType,
            tables: ['oracle_printed'],
            maintenanceRole: 'ops',
          });
          const table = `CREATE TABLE oracle_printed ("${column}" ${columnType} NOT NULL);`;
          await run(
            `DROP TABLE IF EXISTS oracle_printed; ${table} ${scopePolicySql(scope).replaceAll('"ops"', 'PUBLIC')}`,
          );
          const { rows } = await run(
            `SELECT format('CREATE POLICY %I ON public.oracle_printed %s USING (%s) WITH CHECK (%s);', polname,
                      CASE WHEN polname LIKE '%maintenance' THEN 'TO ops' END,
                      pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)) AS sql
               FROM pg_policy WHERE polrelid = 'oracle_printed'::regclass`,
          );
          const dump = `${table} ALTER TABLE ONLY public.oracle_printed FORCE ROW LEVEL SECURITY;
            ALTER TABLE public.oracle_printed ENABLE ROW LEVEL SECURITY; ${rows.map(({ sql }) => sql).join('\n')}`;
          expect(rows).toHaveLength(2);
          expect([
            columnType,
            column,
            migrationScopeViolations(scope, [{ name: 'dump.sql', sql: dump }]).violations,
          ]).toEqual([columnType, column, []]);
          // Another setting, or another type of the cast, is another policy.
          for (const other of [
            dump.replaceAll('app.project_id', 'app.org_id'),
            dump.replaceAll('NULLIF', 'COALESCE'),
          ]) {
            expect(
              migrationScopeViolations(scope, [{ name: 'dump.sql', sql: other }]).violations,
            ).not.toEqual([]);
          }
        }
      }
    });

    it('generated constraint names; a policy after RENAME COLUMN; keys after DROP CONSTRAINT … CASCADE', async () => {
      const long = 'the_identifier_of_the_item_this_row_was_copied_from_in_2019';
      const wide = 'oracle_a_table_with_a_name_that_takes_most_of_the_bytes';
      const accented = '\u00e9'.repeat(30);
      const cases: [string, string[], 'pkey' | 'key' | 'fkey'][] = [
        [wide, [long], 'fkey'],
        [wide, [long], 'fkey'],
        [wide, ['id', 'other'], 'key'],
        [wide, ['id'], 'pkey'],
        ['oracle_short', [long], 'fkey'],
        ['oracle_short', ['id', long], 'key'],
        ['oracle_short', [accented], 'fkey'],
      ];
      await run(`CREATE TABLE oracle_target (id int UNIQUE);
        CREATE TABLE ${wide} (id int, other int, ${long} int);
        CREATE TABLE oracle_short (id int, ${long} int, ${accented} int);
        ALTER TABLE ${wide} ADD FOREIGN KEY (${long}) REFERENCES oracle_target (id);
        ALTER TABLE ${wide} ADD FOREIGN KEY (${long}) REFERENCES oracle_target (id);
        ALTER TABLE ${wide} ADD UNIQUE (id, other);
        ALTER TABLE ${wide} ADD PRIMARY KEY (id);
        ALTER TABLE oracle_short ADD FOREIGN KEY (${long}) REFERENCES oracle_target (id);
        ALTER TABLE oracle_short ADD UNIQUE (id, ${long});
        ALTER TABLE oracle_short ADD FOREIGN KEY (${accented}) REFERENCES oracle_target (id);`);
      const taken = new Set<string>();
      for (const [table, columns, label] of cases) {
        taken.add(generatedConstraintName(table, columns, label, (name) => taken.has(name)));
      }
      const keys = async (): Promise<string[]> =>
        (
          await run(
            `SELECT conname::text AS name FROM pg_constraint
              WHERE conrelid IN ('${wide}'::regclass, 'oracle_short'::regclass) AND contype IN ('p', 'u', 'f') ORDER BY 1`,
          )
        ).rows.map(({ name }) => name as string);
      expect((await keys()).sort()).toEqual([...taken].sort());
      await run('ALTER TABLE oracle_target DROP CONSTRAINT oracle_target_id_key CASCADE');
      expect((await keys()).filter((name) => name.includes('fkey'))).toEqual([]);
      await run(`CREATE TABLE oracle_swap (project_id uuid, project_uuid uuid);
        CREATE POLICY oracle_swap_policy ON oracle_swap USING (project_id IS NOT NULL);
        ALTER TABLE oracle_swap RENAME COLUMN project_id TO project_old;
        ALTER TABLE oracle_swap RENAME COLUMN project_uuid TO project_id;`);
      const { rows } = await run(
        "SELECT pg_get_expr(polqual, polrelid) AS qual FROM pg_policy WHERE polrelid = 'oracle_swap'::regclass",
      );
      expect(rows).toEqual([{ qual: '(project_old IS NOT NULL)' }]);
    });
  },
);
