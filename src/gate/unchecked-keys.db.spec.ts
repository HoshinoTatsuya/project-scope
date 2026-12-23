import type { PoolClient } from 'pg';

import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import { describeDb } from '../testing/describe-db';
import { createScopeTestDatabase } from '../testing/scope-test-database';
import type { ScopeTestDatabase } from '../testing/scope-test-database.type';
import { migrationScopeViolations } from './migration-scope-violations';

const P = "'11111111-1111-4111-8111-111111111111'";
const scope = defineProjectScope({
  setting: 'app.project_id',
  column: 'project_id',
  columnType: SCOPE_COLUMN_TYPE.uuid,
  tables: ['docs', 'items', 'shelves', 'books', 'wide', 'loose', 'racks', 'stuffed', 'copies'],
});
/** The cases an older server refuses to run: the start of the name and the major version that accepts it. */
const SINCE: readonly (readonly [string, number])[] = [
  ['a new partition with a generated column', 16],
  ['SET EXPRESSION', 17],
  ['NOT VALID on a partitioned table', 18],
  ['NOT ENFORCED', 18],
];
const SHELF = 'FOREIGN KEY (project_id, shelf_id) REFERENCES shelves (project_id, id)';
const NEW_KEY = 'FOREIGN KEY (project_id, d) REFERENCES docs (project_id, id)';
/** Inside a plpgsql body: the scope whose rows the block changes, and back to none. */
const CONTEXT = `PERFORM set_config('app.project_id', ${P}, true);`;
const NO_CONTEXT = "PERFORM set_config('app.project_id', '', true);";
const KEY = 'FOREIGN KEY (project_id, doc_id) REFERENCES docs (project_id, id)';
/** Document 1 exists, document 99 does not; `items` has a row of each and no key; `books` has the keys, one good row and one with NULLs. */
const CREATED = `
  CREATE TABLE plain (id int PRIMARY KEY);
  CREATE TABLE "default" (id int PRIMARY KEY);
  CREATE TABLE racks (id int, project_id uuid NOT NULL, PRIMARY KEY (project_id, id)) PARTITION BY LIST (id);
  CREATE TABLE rack_1 PARTITION OF racks FOR VALUES IN (1);
  CREATE TABLE docs (id int, project_id uuid NOT NULL, PRIMARY KEY (project_id, id));
  CREATE TABLE codes (c varchar(20) PRIMARY KEY);
  CREATE TABLE tags (id int PRIMARY KEY, owner int REFERENCES plain (id) ON DELETE CASCADE);
  CREATE TABLE items (id int, project_id uuid NOT NULL, doc_id int, note text,
    plain_ref int DEFAULT 1 CONSTRAINT item_plain REFERENCES plain (id),
    tag int DEFAULT 5 CONSTRAINT item_tag REFERENCES tags (id));
  CREATE TABLE shelves (id int, project_id uuid NOT NULL, PRIMARY KEY (project_id, id)) PARTITION BY LIST (id);
  CREATE TABLE shelf_1 PARTITION OF shelves FOR VALUES IN (1);
  CREATE TABLE shelf_2 PARTITION OF shelves FOR VALUES IN (2);
  CREATE TABLE books (id int, project_id uuid NOT NULL, doc_id int, shelf_id int,
    CONSTRAINT book_doc ${KEY},
    CONSTRAINT book_shelf FOREIGN KEY (project_id, shelf_id) REFERENCES shelves (project_id, id));
  CREATE TABLE copies (id int, project_id uuid NOT NULL, doc_copy int GENERATED ALWAYS AS (id + 0) STORED,
    CONSTRAINT copy_doc FOREIGN KEY (project_id, doc_copy) REFERENCES docs (project_id, id));
  CREATE TABLE wide (id int, project_id uuid NOT NULL, doc_id int, CONSTRAINT wide_doc ${KEY},
    CONSTRAINT positive CHECK (id > 0)) PARTITION BY LIST (id);
  CREATE TABLE wide_5 (id int CONSTRAINT small CHECK (id < 1000), project_id uuid NOT NULL, doc_id int, CONSTRAINT wide_doc ${KEY},
    CONSTRAINT positive CHECK (id > 0));
  ALTER TABLE wide ATTACH PARTITION wide_5 FOR VALUES IN (5);
  CREATE TABLE loose (id int, project_id uuid NOT NULL, doc_id int, CONSTRAINT positive CHECK (id > 0));
  CREATE TABLE stuffed (id int, project_id uuid NOT NULL, doc_id int, extra int, CONSTRAINT own ${KEY},
    CONSTRAINT positive CHECK (id > 0));
  CREATE TABLE lone (id int) PARTITION BY LIST (id);
  CREATE TABLE lone_1 PARTITION OF lone FOR VALUES IN (1);
  INSERT INTO plain VALUES (1), (8);
  INSERT INTO tags VALUES (5, 8);
  INSERT INTO docs VALUES (1, ${P});
  INSERT INTO copies VALUES (1, ${P});
  INSERT INTO wide VALUES (5, ${P}, 1);
  INSERT INTO stuffed VALUES (1, ${P}, 1, 99);
  INSERT INTO shelves VALUES (1, ${P}), (2, ${P});
  INSERT INTO items VALUES (1, ${P}, 1), (2, ${P}, 99);
  INSERT INTO books VALUES (1, ${P}, 1, 1), (2, ${P}, NULL, NULL);
  INSERT INTO racks VALUES (1, ${P});
  INSERT INTO loose VALUES (1, ${P}, 99);
  ${scopePolicySql(scope)}
  ${scopePolicySql({ ...scope, tables: ['shelf_1', 'shelf_2', 'rack_1', 'wide_5'] })}`;

/**
 * Every form in which the server checks a key, run by the owner of the tables under FORCE without a context: the gate
 * refuses exactly the migrations that leave rows a valid key does not hold.
 */
describeDb('keys the server checks without seeing the rows [PG_TEST_URL required]', () => {
  let database: ScopeTestDatabase;
  let client: PoolClient;

  beforeAll(async () => {
    database = await createScopeTestDatabase();
    client = await database.app.connect();
  });
  afterAll(async () => {
    client?.release();
    await database?.drop();
  });
  beforeEach(async () => {
    await client.query(`BEGIN; ${CREATED}`);
  });
  afterEach(async () => {
    await client.query('ROLLBACK');
  });

  /** The keys the catalog calls valid over rows that violate them; without the per-partition copies the server keeps. */
  const orphans = async (): Promise<string[]> => {
    const { rows: keys } = await client.query<{
      name: string;
      tab: string;
      ref: string;
      full: boolean;
      pairs: string[][];
    }>(`
      SELECT c.conname AS name, c.conrelid::regclass::text AS tab, c.confrelid::regclass::text AS ref, c.confmatchtype = 'f' AS full,
             (SELECT json_agg(json_build_array(a.attname, r.attname))
                FROM unnest(c.conkey, c.confkey) AS k(col, refcol)
                JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.col
                JOIN pg_attribute r ON r.attrelid = c.confrelid AND r.attnum = k.refcol) AS pairs
        FROM pg_constraint c
       WHERE c.contype = 'f' AND c.convalidated AND c.conparentid = 0 AND c.connamespace = 'public'::regnamespace`);
    const { rows: tables } = await client.query<{ name: string }>(
      "SELECT oid::regclass::text AS name FROM pg_class WHERE relkind IN ('r', 'p') AND relrowsecurity AND relnamespace = 'public'::regnamespace",
    );
    for (const { name } of tables) {
      await client.query(`ALTER TABLE ${name} NO FORCE ROW LEVEL SECURITY`);
    }
    const found: string[] = [];
    for (const { name, tab, ref, full, pairs } of keys) {
      // MATCH FULL: a row with only some of the columns NULL violates the key too.
      const judged = pairs.map(([column]) => `c.${column} IS NOT NULL`).join(full ? ' OR ' : ' AND ');
      const { rows } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${tab} c WHERE (${judged})
          AND NOT EXISTS (SELECT 1 FROM ${ref} r WHERE ${pairs.map(([column, other]) => `r.${other} = c.${column}`).join(' AND ')})`,
      );
      if ((rows[0]?.n ?? 0) > 0) {
        found.push(name);
      }
    }
    return found;
  };
  const version = async (): Promise<number> =>
    Math.trunc(
      Number(
        (await client.query<{ v: string }>("SELECT current_setting('server_version_num') AS v")).rows[0]?.v,
      ) / 10_000,
    );
  /** Runs the migrations; `false`: this server is older than what they use and has refused them. */
  const ran = async (name: string, sql: string | readonly string[]): Promise<boolean> => {
    const run = async (): Promise<void> => {
      for (const text of [sql].flat()) {
        await client.query(text);
      }
    };
    if ((await version()) < (SINCE.find(([start]) => name.startsWith(start))?.[1] ?? 0)) {
      await expect(run()).rejects.toThrow();
      return false;
    }
    await run();
    return true;
  };
  /** `sql`: one migration, or several in their order. */
  const verdict = (sql: string | readonly string[]): readonly string[] =>
    migrationScopeViolations(scope, [
      { name: '0000_m.sql', sql: CREATED },
      ...[sql].flat().map((text, index) => ({ name: `000${index + 1}_m.sql`, sql: text })),
    ]).violations;
  const NO_FORCE = (...tables: string[]) =>
    tables.map((table) => `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY;`).join(' ');
  const FORCE = (...tables: string[]) => NO_FORCE(...tables).replaceAll('NO FORCE', 'FORCE');

  it('before a migration every key holds', async () => {
    expect(await orphans()).toEqual([]);
  });

  describe('the rows are not checked, and the key is called valid: refused', () => {
    it.each<[string, string | string[]]>([
      ['a key over filled columns', `ALTER TABLE items ADD CONSTRAINT k ${KEY};`],
      [
        'NOT VALID, then VALIDATE',
        `ALTER TABLE items ADD CONSTRAINT k ${KEY} NOT VALID; ALTER TABLE items VALIDATE CONSTRAINT k;`,
      ],
      [
        'VALIDATE of a key added in a DO block, which the gate does not read',
        `DO $$ BEGIN ALTER TABLE items ADD CONSTRAINT k ${KEY} NOT VALID; END $$; ALTER TABLE items VALIDATE CONSTRAINT k;`,
      ],
      ['a serial column with a key', 'ALTER TABLE items ADD COLUMN plain_id serial REFERENCES plain (id);'],
      [
        'a column with a default and a key',
        'ALTER TABLE items ADD COLUMN plain_id int DEFAULT 44 REFERENCES plain (id);',
      ],
      [
        'a generated column with a key',
        'ALTER TABLE items ADD COLUMN plain_id int GENERATED ALWAYS AS (id * 10) STORED REFERENCES plain (id);',
      ],
      [
        'an identity column, then a key',
        'ALTER TABLE items ADD COLUMN plain_id int GENERATED ALWAYS AS IDENTITY; ALTER TABLE items ADD FOREIGN KEY (plain_id) REFERENCES plain (id);',
      ],
      [
        'a new column filled with another type, then a key',
        'ALTER TABLE items ADD COLUMN plain_id text; ALTER TABLE items ALTER COLUMN plain_id TYPE int USING 7; ALTER TABLE items ADD FOREIGN KEY (plain_id) REFERENCES plain (id);',
      ],
      [
        'TYPE … USING of the column of a key',
        'ALTER TABLE books ALTER COLUMN doc_id TYPE bigint USING doc_id + 100;',
      ],
      [
        'TYPE … USING of the referenced column',
        'ALTER TABLE docs ALTER COLUMN id SET DATA TYPE bigint USING (id + 100);',
      ],
      [
        'MATCH FULL over a new column: the row is NULL in one column only',
        'ALTER TABLE items ADD COLUMN new_id int; ALTER TABLE items ADD CONSTRAINT k FOREIGN KEY (project_id, new_id) REFERENCES docs (project_id, id) MATCH FULL;',
      ],
      [
        'the same key back with MATCH FULL',
        `ALTER TABLE books DROP CONSTRAINT book_doc; ALTER TABLE books ADD CONSTRAINT book_doc ${KEY} MATCH FULL;`,
      ],
      ['DETACH of a referenced partition', 'ALTER TABLE shelves DETACH PARTITION shelf_1;'],
      [
        'DETACH with FORCE lifted from the referencing table only',
        `${NO_FORCE('books')} ALTER TABLE shelves DETACH PARTITION shelf_1; ${FORCE('books')}`,
      ],
      ['ATTACH of a partition without a key', 'ALTER TABLE wide ATTACH PARTITION loose FOR VALUES IN (1);'],
      [
        'the key dropped, a row written under BYPASSRLS or a context, the key back',
        `ALTER TABLE books DROP CONSTRAINT book_doc; SELECT set_config('app.project_id', ${P}, true); UPDATE books SET doc_id = 99; SELECT set_config('app.project_id', '', true); ALTER TABLE books ADD CONSTRAINT book_doc ${KEY};`,
      ],
      [
        'a table filled through a view in the same migration',
        `CREATE TABLE fresh (project_id uuid NOT NULL, doc_id int);
         ${scopePolicySql({ ...scope, tables: ['fresh'] })}
         CREATE VIEW fresh_view WITH (security_invoker = true) AS SELECT * FROM fresh;
         SELECT set_config('app.project_id', ${P}, true); INSERT INTO fresh_view VALUES (${P}, 99); SELECT set_config('app.project_id', '', true);
         ALTER TABLE fresh ADD CONSTRAINT k ${KEY};`,
      ],
      [
        'the key dropped, a referenced partition detached, the key back',
        `ALTER TABLE books DROP CONSTRAINT book_shelf; ALTER TABLE shelves DETACH PARTITION shelf_1; ALTER TABLE books ADD CONSTRAINT book_shelf ${SHELF};`,
      ],
      [
        'the key dropped, a referenced partition dropped, the key back',
        `ALTER TABLE books DROP CONSTRAINT book_shelf; DROP TABLE shelf_1; ALTER TABLE books ADD CONSTRAINT book_shelf ${SHELF};`,
      ],
      [
        'the key dropped, a referenced partition truncated, the key back',
        `ALTER TABLE books DROP CONSTRAINT book_shelf; GRANT TRUNCATE ON shelf_1 TO CURRENT_USER; TRUNCATE shelf_1; ALTER TABLE books ADD CONSTRAINT book_shelf ${SHELF};`,
      ],
      [
        'the key dropped, the referenced table outside the scope truncated, the key back',
        'ALTER TABLE items DROP CONSTRAINT item_plain; ALTER TABLE tags DROP CONSTRAINT tags_owner_fkey; TRUNCATE plain; ALTER TABLE items ADD CONSTRAINT item_plain FOREIGN KEY (plain_ref) REFERENCES plain (id);',
      ],
      [
        'the key dropped, referenced rows deleted, the key back',
        'ALTER TABLE items DROP CONSTRAINT item_plain; DELETE FROM plain WHERE id = 1; ALTER TABLE items ADD CONSTRAINT item_plain FOREIGN KEY (plain_ref) REFERENCES plain (id);',
      ],
      [
        'the key dropped, referenced rows changed by ON CONFLICT DO UPDATE, the key back',
        'ALTER TABLE items DROP CONSTRAINT item_plain; INSERT INTO plain VALUES (1) ON CONFLICT (id) DO UPDATE SET id = 100; ALTER TABLE items ADD CONSTRAINT item_plain FOREIGN KEY (plain_ref) REFERENCES plain (id);',
      ],
      [
        'the key dropped, a filled partition attached, the key back',
        `ALTER TABLE wide DROP CONSTRAINT wide_doc; ALTER TABLE wide ATTACH PARTITION loose FOR VALUES IN (1); ALTER TABLE wide ADD CONSTRAINT wide_doc ${KEY};`,
      ],
      [
        'a new column of a partitioned table, a partition attached with the column filled, a key',
        'ALTER TABLE wide ADD COLUMN extra int; ALTER TABLE wide ATTACH PARTITION stuffed FOR VALUES IN (1); ALTER TABLE wide ADD CONSTRAINT k FOREIGN KEY (project_id, extra) REFERENCES docs (project_id, id);',
      ],
      [
        'a new column filled in a DO block, then a key',
        `ALTER TABLE items ADD COLUMN d int; DO $$ BEGIN ${CONTEXT} UPDATE items SET d = 77; ${NO_CONTEXT} END $$; ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'a new column filled in a DO block with a quoted body, then a key',
        `ALTER TABLE items ADD COLUMN d int; DO '${`BEGIN ${CONTEXT} UPDATE items SET d = 77; ${NO_CONTEXT} END`.replaceAll("'", "''")}'; ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'a new column filled by EXECUTE in a DO block, then a key',
        `ALTER TABLE items ADD COLUMN d int; DO $$ BEGIN ${CONTEXT} EXECUTE 'UPDATE ' || 'items SET d = 77'; ${NO_CONTEXT} END $$; ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'a new column filled by a function, then a key',
        `ALTER TABLE items ADD COLUMN d int; CREATE FUNCTION fill() RETURNS void LANGUAGE plpgsql AS $$ BEGIN ${CONTEXT} UPDATE items SET d = 77; ${NO_CONTEXT} END $$; SELECT fill(); ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'a new column filled by a procedure, then a key',
        `ALTER TABLE items ADD COLUMN d int; CREATE PROCEDURE fill() LANGUAGE plpgsql AS $$ BEGIN ${CONTEXT} UPDATE items SET d = 77; ${NO_CONTEXT} END $$; CALL fill(); ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'a new column filled by a trigger of another table, then a key',
        `ALTER TABLE items ADD COLUMN d int; CREATE FUNCTION fill() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${CONTEXT} UPDATE items SET d = 77; ${NO_CONTEXT} RETURN NULL; END $$;
         CREATE TRIGGER t AFTER INSERT ON plain FOR EACH STATEMENT EXECUTE FUNCTION fill(); INSERT INTO plain VALUES (50); ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'a referenced partition dropped with CASCADE, the key back',
        `DROP TABLE shelf_1 CASCADE; ALTER TABLE books ADD CONSTRAINT book_place ${SHELF};`,
      ],
      [
        'NOT VALID that held, the referenced column rewritten, VALIDATE',
        [
          'ALTER TABLE items DROP CONSTRAINT item_plain; ALTER TABLE items ADD CONSTRAINT item_plain FOREIGN KEY (plain_ref) REFERENCES plain (id) NOT VALID;',
          'ALTER TABLE tags DROP CONSTRAINT tags_owner_fkey; ALTER TABLE plain ALTER COLUMN id TYPE int USING id + 500;',
          'ALTER TABLE items VALIDATE CONSTRAINT item_plain;',
        ],
      ],
      [
        'a new column filled by a function that a function of a DO block calls, then a key',
        `ALTER TABLE items ADD COLUMN d int; CREATE FUNCTION inner_fill() RETURNS void LANGUAGE plpgsql AS $$ BEGIN ${CONTEXT} UPDATE items SET d = 77; ${NO_CONTEXT} END $$;
         CREATE FUNCTION outer_fill() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM inner_fill(); END $$; DO $$ BEGIN PERFORM outer_fill(); END $$; ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'the key of a partitioned table dropped with the one of its partition, rows changed, the key back',
        `ALTER TABLE wide DROP CONSTRAINT wide_doc; SELECT set_config('app.project_id', ${P}, true); UPDATE wide SET doc_id = 99; SELECT set_config('app.project_id', '', true);
         ALTER TABLE wide ADD CONSTRAINT wide_doc ${KEY};`,
      ],
      [
        'DETACH, the own key of the partition dropped, rows changed, the key back',
        `ALTER TABLE wide DETACH PARTITION wide_5; ALTER TABLE wide_5 DROP CONSTRAINT wide_doc; SELECT set_config('app.project_id', ${P}, true); UPDATE wide_5 SET doc_id = 99; SELECT set_config('app.project_id', '', true);
         ALTER TABLE wide_5 ADD CONSTRAINT wide_doc ${KEY};`,
      ],
      [
        'a new column filled in a DO block after a comment with an apostrophe, then a key',
        `ALTER TABLE items ADD COLUMN d int; DO $$ BEGIN ${CONTEXT}
         -- don't leave it empty
         UPDATE items SET d = 77 WHERE note IS DISTINCT FROM 'x'; ${NO_CONTEXT} END $$; ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'a new column filled by TRUNCATE and INSERT in a DO block, then a key',
        `GRANT TRUNCATE ON items TO CURRENT_USER; ALTER TABLE items ADD COLUMN d int; DO $$ BEGIN ${CONTEXT} TRUNCATE items; INSERT INTO items (id, project_id, d) VALUES (1, ${P}, 77); ${NO_CONTEXT} END $$; ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'a new column filled by a prepared statement, then a key',
        `ALTER TABLE items ADD COLUMN d int; PREPARE fill AS UPDATE items SET d = 77; SELECT set_config('app.project_id', ${P}, true); EXECUTE fill; SELECT set_config('app.project_id', '', true); DEALLOCATE fill; ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'rows deleted by the cascade of another key, then a key that referenced them back',
        'ALTER TABLE items DROP CONSTRAINT item_tag; DELETE FROM plain WHERE id = 8; ALTER TABLE items ADD CONSTRAINT item_tag FOREIGN KEY (tag) REFERENCES tags (id);',
      ],
      [
        'the key dropped, referenced rows deleted through a view, the key back',
        [
          'CREATE VIEW plain_view WITH (security_invoker = true) AS SELECT id FROM plain;',
          'ALTER TABLE items DROP CONSTRAINT item_plain; DELETE FROM plain_view WHERE id = 1; ALTER TABLE items ADD CONSTRAINT item_plain FOREIGN KEY (plain_ref) REFERENCES plain (id);',
        ],
      ],
      [
        'the key dropped, its own column rewritten, the key back',
        'ALTER TABLE items DROP CONSTRAINT item_plain; ALTER TABLE items ALTER COLUMN plain_ref TYPE int USING 44; ALTER TABLE items ADD CONSTRAINT item_plain FOREIGN KEY (plain_ref) REFERENCES plain (id);',
      ],
      [
        'the key dropped, the referenced table truncated in a DO block, the key back',
        'ALTER TABLE items DROP CONSTRAINT item_plain, DROP CONSTRAINT item_tag; ALTER TABLE tags DROP CONSTRAINT tags_owner_fkey; DO $$ BEGIN TRUNCATE plain; END $$; ALTER TABLE items ADD CONSTRAINT item_plain FOREIGN KEY (plain_ref) REFERENCES plain (id);',
      ],
      [
        'the key dropped, referenced rows deleted by a prepared statement, the key back',
        'PREPARE wipe AS DELETE FROM plain WHERE id = 1; ALTER TABLE items DROP CONSTRAINT item_plain; EXECUTE wipe; DEALLOCATE wipe; ALTER TABLE items ADD CONSTRAINT item_plain FOREIGN KEY (plain_ref) REFERENCES plain (id);',
      ],
      [
        'NOT VALID that held, a referenced partition detached, VALIDATE',
        [
          `ALTER TABLE books DROP CONSTRAINT book_shelf; ALTER TABLE books ADD CONSTRAINT book_shelf ${SHELF} NOT VALID; ALTER TABLE shelves DETACH PARTITION shelf_1;`,
          'ALTER TABLE books VALIDATE CONSTRAINT book_shelf;',
        ],
      ],
      [
        'NOT VALID on a partitioned table, a filled partition attached, VALIDATE',
        [
          `ALTER TABLE wide DROP CONSTRAINT wide_doc; ALTER TABLE wide ADD CONSTRAINT wide_doc ${KEY} NOT VALID;`,
          'ALTER TABLE wide ATTACH PARTITION loose FOR VALUES IN (1);',
          'ALTER TABLE wide VALIDATE CONSTRAINT wide_doc;',
        ],
      ],
      [
        'NOT ENFORCED on a partitioned table, rows changed, ENFORCED',
        [
          'ALTER TABLE wide ALTER CONSTRAINT wide_doc NOT ENFORCED;',
          `SELECT set_config('app.project_id', ${P}, true); UPDATE wide SET doc_id = 99; SELECT set_config('app.project_id', '', true);`,
          'ALTER TABLE wide ALTER CONSTRAINT wide_doc ENFORCED;',
        ],
      ],
      [
        'DETACH of a partition whose key has a name of its own, that key dropped, rows changed, the key back',
        [
          `CREATE TABLE part (id int, project_id uuid NOT NULL, doc_id int, CONSTRAINT own ${KEY}, CONSTRAINT positive CHECK (id > 0));
           ${scopePolicySql({ ...scope, tables: ['part'] })} ALTER TABLE wide ATTACH PARTITION part FOR VALUES IN (3);`,
          `ALTER TABLE wide DETACH PARTITION part; ALTER TABLE part DROP CONSTRAINT own; SELECT set_config('app.project_id', ${P}, true); INSERT INTO part VALUES (3, ${P}, 99); SELECT set_config('app.project_id', '', true);
           ALTER TABLE part ADD CONSTRAINT own ${KEY};`,
        ],
      ],
      [
        'SET EXPRESSION of a generated column with a key',
        'ALTER TABLE copies ALTER COLUMN doc_copy SET EXPRESSION AS (id + 50);',
      ],
      ['a quoted "serial" with a key', 'ALTER TABLE items ADD COLUMN d "serial" REFERENCES plain (id);'],
      [
        'the key as older drizzle-kit versions wrote it',
        `DO $$ BEGIN\n ALTER TABLE "items" ADD CONSTRAINT "k" ${KEY} ON DELETE no action ON UPDATE no action;\nEXCEPTION\n WHEN duplicate_object THEN null;\nEND $$;`,
      ],
      [
        'NOT VALID over rows in one migration, VALIDATE in the next',
        [`ALTER TABLE items ADD CONSTRAINT k ${KEY} NOT VALID;`, 'ALTER TABLE items VALIDATE CONSTRAINT k;'],
      ],
      [
        'NOT VALID that held, new values of the column, VALIDATE',
        [
          `ALTER TABLE items ADD COLUMN d int; ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY} NOT VALID;`,
          'ALTER TABLE items ALTER COLUMN d TYPE int USING 77;',
          'ALTER TABLE items VALIDATE CONSTRAINT k;',
        ],
      ],
      [
        'a filled table under the name of a dropped empty one',
        `CREATE TABLE items_new (id int); DROP TABLE items_new; ALTER TABLE items RENAME TO items_new; ALTER TABLE items_new ADD CONSTRAINT k ${KEY};`,
      ],
    ])('%s', async (name, sql) => {
      // One statement of each case is the wrong one: a second refusal would hide that the first is missing. Several keys
      // lead to the referenced column.
      const refused = verdict(sql).filter((text) => /is checked after FORCE/.test(text));
      expect(new Set(refused).size).toBe(name === 'TYPE … USING of the referenced column' ? 5 : 1);
      if (await ran(name, sql)) {
        expect(await orphans()).not.toEqual([]);
      }
    });
  });

  describe('no row can violate the key, or the check is honest: not refused', () => {
    it.each<[string, string | string[]]>([
      [
        'a new column without a value and its key (drizzle-kit writes two statements)',
        'ALTER TABLE items ADD COLUMN new_id int; ALTER TABLE items ADD CONSTRAINT k FOREIGN KEY (project_id, new_id) REFERENCES docs (project_id, id) ON DELETE no action ON UPDATE no action;',
      ],
      [
        'the same in one statement',
        'ALTER TABLE items ADD COLUMN new_id int, ADD CONSTRAINT k FOREIGN KEY (project_id, new_id) REFERENCES docs (project_id, id);',
      ],
      [
        'a renamed new column',
        'ALTER TABLE items ADD COLUMN x int; ALTER TABLE items RENAME COLUMN x TO new_id; ALTER TABLE items ADD CONSTRAINT k FOREIGN KEY (project_id, new_id) REFERENCES docs (project_id, id);',
      ],
      ['DEFAULT NULL', 'ALTER TABLE items ADD COLUMN plain_id int DEFAULT NULL REFERENCES plain (id);'],
      [
        'ON DELETE SET DEFAULT',
        'ALTER TABLE items ADD COLUMN plain_id int REFERENCES plain (id) ON DELETE SET DEFAULT;',
      ],
      ['a column called "default"', 'ALTER TABLE items ADD COLUMN "default" int REFERENCES plain (id);'],
      [
        'the same key with another ON DELETE (drizzle-kit drops and adds it)',
        `ALTER TABLE books DROP CONSTRAINT book_doc; ALTER TABLE books ADD CONSTRAINT book_doc ${KEY} ON DELETE cascade ON UPDATE no action;`,
      ],
      [
        'the same key after a rename of the table and the column',
        'ALTER TABLE books DROP CONSTRAINT book_doc; ALTER TABLE books RENAME TO volumes; ALTER TABLE volumes RENAME COLUMN doc_id TO d; ALTER TABLE volumes ADD CONSTRAINT k FOREIGN KEY (d, project_id) REFERENCES docs (id, project_id);',
      ],
      [
        'a second key over the same columns',
        `ALTER TABLE books ADD CONSTRAINT again ${KEY} ON DELETE CASCADE;`,
      ],
      ['VALIDATE of a key that is valid', 'ALTER TABLE books VALIDATE CONSTRAINT book_doc;'],
      [
        'VALIDATE of a CHECK constraint, named and not',
        'ALTER TABLE items ADD CONSTRAINT c CHECK (id > 0) NOT VALID; ALTER TABLE items VALIDATE CONSTRAINT c; ALTER TABLE items ADD CHECK (doc_id > 0) NOT VALID; ALTER TABLE items VALIDATE CONSTRAINT items_doc_id_check;',
      ],
      [
        'a type change that keeps the values',
        'ALTER TABLE books ALTER COLUMN doc_id SET DATA TYPE bigint USING "doc_id"::bigint;',
      ],
      ['a type change without USING', 'ALTER TABLE books ALTER COLUMN doc_id TYPE bigint;'],
      [
        'TYPE … USING of a column without a key',
        "ALTER TABLE books ADD COLUMN n int; ALTER TABLE books ALTER COLUMN n TYPE text USING 'x';",
      ],
      [
        'a key of older drizzle-kit versions, then another ON DELETE from a newer one',
        [
          `CREATE TABLE late (id int, project_id uuid NOT NULL, doc_id int);
           DO $$ BEGIN\n ALTER TABLE "late" ADD CONSTRAINT "late_doc" ${KEY} ON DELETE no action;\nEXCEPTION\n WHEN duplicate_object THEN null;\nEND $$;
           INSERT INTO late VALUES (1, ${P}, 1); ${scopePolicySql({ ...scope, tables: ['late'] })}`,
          `ALTER TABLE "late" DROP CONSTRAINT "late_doc"; ALTER TABLE "late" ADD CONSTRAINT "late_doc" ${KEY} ON DELETE cascade;`,
        ],
      ],
      [
        'the same key wrapped in DO again: it exists, nothing happens',
        `DO $$ BEGIN ALTER TABLE books ADD CONSTRAINT book_doc ${KEY}; EXCEPTION WHEN duplicate_object THEN null; END $$;`,
      ],
      [
        'a new column with a NOT VALID key, VALIDATE in the next migration',
        [
          `ALTER TABLE items ADD COLUMN d int; ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY} NOT VALID;`,
          'ALTER TABLE items VALIDATE CONSTRAINT k;',
        ],
      ],
      [
        'another ON DELETE with NOT VALID, VALIDATE in the next migration',
        [
          `ALTER TABLE books DROP CONSTRAINT book_doc; ALTER TABLE books ADD CONSTRAINT book_doc ${KEY} ON DELETE CASCADE NOT VALID;`,
          'ALTER TABLE books VALIDATE CONSTRAINT book_doc;',
        ],
      ],
      [
        'NOT VALID in CREATE TABLE, which the server marks valid at once',
        [
          `CREATE TABLE fresh (project_id uuid NOT NULL, doc_id int, CONSTRAINT k ${KEY} NOT VALID); ${scopePolicySql({ ...scope, tables: ['fresh'] })}`,
          'ALTER TABLE fresh VALIDATE CONSTRAINT k;',
        ],
      ],
      [
        'a new table with a generated column',
        `CREATE TABLE fresh (id int, project_id uuid NOT NULL, doc_id int, twice int GENERATED ALWAYS AS (id * 2) STORED);
         ${scopePolicySql({ ...scope, tables: ['fresh'] })} ALTER TABLE fresh ADD CONSTRAINT k ${KEY};`,
      ],
      [
        'DETACH and ATTACH with other bounds',
        'ALTER TABLE wide DETACH PARTITION wide_5; ALTER TABLE wide ATTACH PARTITION wide_5 FOR VALUES IN (5, 6);',
      ],
      [
        'DETACH, then another ON DELETE of the key the partition kept',
        [
          'ALTER TABLE wide DETACH PARTITION wide_5;',
          `ALTER TABLE wide_5 DROP CONSTRAINT wide_doc; ALTER TABLE wide_5 ADD CONSTRAINT wide_doc ${KEY} ON DELETE CASCADE;`,
        ],
      ],
      [
        'DETACH, then VALIDATE of the CHECK the partition kept',
        [
          'ALTER TABLE wide ADD CONSTRAINT c CHECK (id > 0) NOT VALID; ALTER TABLE wide DETACH PARTITION wide_5;',
          'ALTER TABLE wide_5 VALIDATE CONSTRAINT c;',
        ],
      ],
      [
        'VALIDATE of a CHECK from CREATE TABLE, of a table and of a column',
        'ALTER TABLE wide_5 VALIDATE CONSTRAINT positive; ALTER TABLE wide_5 VALIDATE CONSTRAINT small;',
      ],
      [
        'VALIDATE of a renamed CHECK without a name of its own',
        'ALTER TABLE items ADD CHECK (id > 0) NOT VALID; ALTER TABLE items RENAME CONSTRAINT items_id_check TO c2; ALTER TABLE items VALIDATE CONSTRAINT c2;',
      ],
      [
        'VALIDATE of a CHECK that a child inherited',
        [
          `CREATE TABLE heir () INHERITS (items); ${scopePolicySql({ ...scope, tables: ['heir'] })}
           ALTER TABLE items ADD CONSTRAINT c CHECK (id > 0) NOT VALID;`,
          'ALTER TABLE heir VALIDATE CONSTRAINT c;',
        ],
      ],
      [
        'a new column of an inheritance parent, a key of the child over it',
        [
          `CREATE TABLE heir () INHERITS (items); ${scopePolicySql({ ...scope, tables: ['heir'] })}
           SELECT set_config('app.project_id', ${P}, true); INSERT INTO heir (id, project_id, doc_id) VALUES (3, ${P}, 99); SELECT set_config('app.project_id', '', true);`,
          `ALTER TABLE items ADD COLUMN d int; ALTER TABLE heir ADD CONSTRAINT k ${NEW_KEY};`,
        ],
      ],
      [
        'the key dropped, a row added to the referenced table, the key back',
        'ALTER TABLE items DROP CONSTRAINT item_plain; INSERT INTO plain VALUES (2); ALTER TABLE items ADD CONSTRAINT item_plain FOREIGN KEY (plain_ref) REFERENCES plain (id) ON DELETE CASCADE;',
      ],
      [
        'NOT VALID in the statement that adds the column, VALIDATE later',
        [
          `ALTER TABLE items ADD COLUMN d int, ADD CONSTRAINT k ${NEW_KEY} NOT VALID;`,
          'ALTER TABLE items VALIDATE CONSTRAINT k;',
        ],
      ],
      [
        'TRUNCATE of the referenced table with CASCADE, then a key',
        `GRANT TRUNCATE ON items TO CURRENT_USER; TRUNCATE plain CASCADE; ALTER TABLE items ADD CONSTRAINT k ${KEY};`,
      ],
      [
        'TRUNCATE of a partitioned table, then a key',
        'GRANT TRUNCATE ON wide, wide_5 TO CURRENT_USER; TRUNCATE TABLE wide RESTART IDENTITY; ALTER TABLE wide ADD CONSTRAINT k FOREIGN KEY (project_id, id) REFERENCES docs (project_id, id);',
      ],
      [
        'rows deleted between a new column and its key',
        `ALTER TABLE items ADD COLUMN d int; DELETE FROM plain WHERE id = 1000; ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'rows of the table deleted between a new column and its key',
        `ALTER TABLE items ADD COLUMN d int; DELETE FROM items; ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'another ON DELETE of the key of a partitioned table, a partition without a declaration of its own',
        [
          `CREATE TABLE wide_6 PARTITION OF wide FOR VALUES IN (6); ${scopePolicySql({ ...scope, tables: ['wide_6'] })}
           SELECT set_config('app.project_id', ${P}, true); INSERT INTO wide VALUES (6, ${P}, 1); SELECT set_config('app.project_id', '', true);`,
          `ALTER TABLE wide DROP CONSTRAINT wide_doc; ALTER TABLE wide ADD CONSTRAINT wide_doc ${KEY} ON DELETE CASCADE;`,
        ],
      ],
      [
        'DETACH, then another ON DELETE of the key that came from the partitioned table',
        [
          `CREATE TABLE wide_6 PARTITION OF wide FOR VALUES IN (6); ${scopePolicySql({ ...scope, tables: ['wide_6'] })}
           SELECT set_config('app.project_id', ${P}, true); INSERT INTO wide VALUES (6, ${P}, 1); SELECT set_config('app.project_id', '', true);`,
          'ALTER TABLE wide DETACH PARTITION wide_6;',
          `ALTER TABLE wide_6 DROP CONSTRAINT wide_doc; ALTER TABLE wide_6 ADD CONSTRAINT wide_doc ${KEY} ON DELETE CASCADE;`,
        ],
      ],
      [
        'VALIDATE of a CHECK declared with a new column',
        'ALTER TABLE items ADD COLUMN size int CONSTRAINT tiny CHECK (size < 5); ALTER TABLE items VALIDATE CONSTRAINT tiny;',
      ],
      [
        'a new partition with a generated column of its own',
        `CREATE TABLE gen (id int, project_id uuid NOT NULL, twice int GENERATED ALWAYS AS (id * 2) STORED) PARTITION BY LIST (id);
         CREATE TABLE gen_1 PARTITION OF gen (twice GENERATED ALWAYS AS (id * 3) STORED) FOR VALUES IN (1);
         ${scopePolicySql({ ...scope, tables: ['gen', 'gen_1'] })} ALTER TABLE gen ADD CONSTRAINT k FOREIGN KEY (project_id, id) REFERENCES docs (project_id, id);`,
      ],
      [
        'TRUNCATE, then a key',
        `GRANT TRUNCATE ON items TO CURRENT_USER; TRUNCATE items; ALTER TABLE items ADD CONSTRAINT k ${KEY};`,
      ],
      [
        'the column set to NULL by a type change between DROP and ADD',
        `ALTER TABLE books DROP CONSTRAINT book_doc; ALTER TABLE books ALTER COLUMN doc_id TYPE int USING NULL::int; ALTER TABLE books ADD CONSTRAINT book_doc ${KEY};`,
      ],
      [
        'casts of the column named with its table, nested and in parentheses',
        'ALTER TABLE books ALTER COLUMN doc_id TYPE bigint USING books.doc_id::bigint; ALTER TABLE books ALTER COLUMN doc_id TYPE int USING CAST((doc_id)::text AS int);',
      ],
      [
        'DEFAULT NULL with a cast to a type with a modifier',
        'ALTER TABLE items ADD COLUMN c varchar(20) DEFAULT NULL::varchar(20) REFERENCES codes (c);',
      ],
      [
        'a DO block that changes no rows between a new column and its key',
        `ALTER TABLE items ADD COLUMN d int; DO $$ BEGIN CREATE TYPE mood AS ENUM ('calm'); EXCEPTION WHEN duplicate_object THEN null; END $$; ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'a function of the server called between a new column and its key',
        `ALTER TABLE items ADD COLUMN d int; SELECT set_config('app.note', 'x', true); ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'a key to a table called "default"',
        'ALTER TABLE items ADD COLUMN plain_id int REFERENCES "default" (id);',
      ],
      [
        'DETACH while the referencing table is new and empty',
        `CREATE TABLE fresh (project_id uuid NOT NULL, rack_id int, FOREIGN KEY (project_id, rack_id) REFERENCES racks (project_id, id));
         ${scopePolicySql({ ...scope, tables: ['fresh'] })}
         ALTER TABLE racks DETACH PARTITION rack_1;`,
      ],
      ['DETACH of a partition nothing refers to', 'ALTER TABLE lone DETACH PARTITION lone_1;'],
      [
        'ATTACH of a partition with its own key',
        `CREATE TABLE part (id int, project_id uuid NOT NULL, doc_id int, CONSTRAINT own ${KEY}, CONSTRAINT positive CHECK (id > 0));
         ${scopePolicySql({ ...scope, tables: ['part'] })}
         ALTER TABLE wide ATTACH PARTITION part FOR VALUES IN (3);`,
      ],
    ])('%s', async (name, sql) => {
      const refused = verdict(sql).filter((text) => /is checked after FORCE/.test(text));
      expect(refused).toEqual([]);
      if (await ran(name, sql)) {
        expect(await orphans()).toEqual([]);
      }
    });

    it.each<[string, string]>([
      [
        'a cast that loses precision',
        `INSERT INTO codes VALUES ('long'); ALTER TABLE items ADD COLUMN c varchar(20) CONSTRAINT k REFERENCES codes (c); SELECT set_config('app.project_id', ${P}, true); UPDATE items SET c = 'long';
         SELECT set_config('app.project_id', '', true); ALTER TABLE items ALTER COLUMN c TYPE varchar(2) USING c::varchar(2);`,
      ],
      [
        'a domain with a default',
        `CREATE DOMAIN number AS int DEFAULT 77; ALTER TABLE items ADD COLUMN d number; ALTER TABLE items ADD CONSTRAINT k ${NEW_KEY};`,
      ],
      [
        'a column an INHERITS child had before its parent',
        `CREATE TABLE heir (d int) INHERITS (items); INSERT INTO heir (project_id, d) VALUES (${P}, 77); ${scopePolicySql({ ...scope, tables: ['heir'] })}
         INSERT INTO plain VALUES (99); ALTER TABLE items ADD COLUMN d int; ALTER TABLE heir ADD CONSTRAINT k ${NEW_KEY};`,
      ],
    ])('not seen, as the README says: %s', async (_, sql) => {
      await client.query(sql);
      expect(await orphans()).toEqual(['k']);
      expect(verdict(sql).filter((text) => /is checked after FORCE/.test(text))).toEqual([]);
    });

    it.each(['ALWAYS', 'BY DEFAULT'])(
      'an identity column (%s) declared with a key: the server checks it under no role, so the gate has nothing to advise',
      async (form) => {
        const sql = `ALTER TABLE items ADD COLUMN plain_id int GENERATED ${form} AS IDENTITY REFERENCES plain (id);`;
        await client.query(`${NO_FORCE('items')} ${sql} ${FORCE('items')}`);
        expect(await orphans()).toEqual(['items_plain_id_fkey']);
        expect(verdict(sql)).toEqual([]);
      },
    );

    it('between NO FORCE and FORCE on both sides the server refuses the row itself', async () => {
      const lifted: [string, string][] = [
        [
          `${NO_FORCE('items', 'docs')} ALTER TABLE items ADD CONSTRAINT k ${KEY}; ${FORCE('items', 'docs')}`,
          '23503',
        ],
        [
          `${NO_FORCE('books', 'docs')} ALTER TABLE books ALTER COLUMN doc_id TYPE bigint USING doc_id + 100; ${FORCE('books', 'docs')}`,
          '23503',
        ],
        [
          `${NO_FORCE('books', 'shelves', 'shelf_1')} ALTER TABLE shelves DETACH PARTITION shelf_1; ${FORCE('books', 'shelves', 'shelf_1')}`,
          '23503',
        ],
      ];
      for (const [sql, code] of lifted) {
        // A detached partition is a table of its own now: that is another rule.
        expect(verdict(sql).filter((text) => /is checked after FORCE/.test(text))).toEqual([]);
        await client.query('SAVEPOINT s');
        await expect(client.query(sql)).rejects.toMatchObject({ code });
        await client.query('ROLLBACK TO s');
      }
    });
  });
});
