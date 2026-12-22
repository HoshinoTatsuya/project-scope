import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import { migrationScopeViolations } from './migration-scope-violations';

const SCOPE = defineProjectScope({
  setting: 'app.project_id',
  column: 'project_id',
  columnType: SCOPE_COLUMN_TYPE.uuid,
  tables: ['items'],
  maintenanceRole: 'app_maintenance',
});
const TABLE = 'CREATE TABLE "items" ("id" serial PRIMARY KEY, "project_id" uuid NOT NULL, "body" text);';
const INIT = `${TABLE}\n${scopePolicySql(SCOPE)}`;

const check = (migrations: string[], first: string = INIT): readonly string[] =>
  migrationScopeViolations(
    SCOPE,
    [first, ...migrations].map((sql, index) => ({ name: `000${index}_m.sql`, sql })),
  ).violations;

const silent = (what: string): string =>
  `0001_m.sql: ${what} reads items after FORCE ROW LEVEL SECURITY — run by a role subject to the policies and without a scope context it reads zero rows and reports no error; run it under a role that bypasses RLS or with the context of each scope, check the row counts, and add the file to dataMigrations with a reason`;

/**
 * Code executed with owner rights, and what changes the meaning of names in a
 * migration: each case is a history after which scope A reads or
 * changes the rows of B, while the gate answered "clean" by the text. Next to it is a legitimate
 * twin on which there must be no violation.
 */
describe('migrationScopeViolations: owner rights, EXPLAIN ANALYZE, search_path, file privileges', () => {
  it('SECURITY DEFINER with a BEGIN ATOMIC body: a scope table in the SECOND statement of the body is a violation; the twin without it is clean, and the body is not read as migration statements', () => {
    const definer = (body: string): string =>
      `CREATE FUNCTION counted() RETURNS bigint LANGUAGE sql SECURITY DEFINER\nBEGIN ATOMIC\n  SELECT 1;\n  ${body};\nEND;`;
    expect(check([definer('SELECT count(*) FROM items')])).toEqual([
      '0001_m.sql: a SECURITY DEFINER function over a scope table (counted) — it runs with the rights of its owner: the policies are applied to the owner, not to the caller, and an owner that bypasses them opens the rows of all scopes',
    ]);
    expect(check([definer('SELECT count(*) FROM pg_class')])).toEqual([]);
  });

  it('SECURITY DEFINER that calls a function over a scope table (in any order of creation) is a violation; the twin without a scope table is clean', () => {
    const inner =
      "CREATE FUNCTION inner_bodies() RETURNS SETOF text LANGUAGE sql AS 'SELECT body FROM items';";
    const outer =
      'CREATE FUNCTION outer_bodies() RETURNS SETOF text LANGUAGE sql SECURITY DEFINER AS $$ SELECT * FROM inner_bodies() $$;';
    const expected = [
      '0002_m.sql: SECURITY DEFINER function outer_bodies touches a scope table through inner_bodies — it runs with the rights of its owner: the policies are applied to the owner, not to the caller, and an owner that bypasses them opens the rows of all scopes',
    ];
    expect(check([inner, outer])).toEqual(expected);
    expect(
      check(['CREATE FUNCTION placeholder() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;', outer, inner]),
    ).toEqual(expected);
    // A trigger function with owner rights on ANOTHER table calls a cleanup of a scope table.
    expect(
      check([
        'CREATE TABLE notes (id int);',
        'CREATE FUNCTION wipe() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$BEGIN PERFORM purge_all(); RETURN NEW; END$$;',
        "CREATE FUNCTION purge_all() RETURNS void LANGUAGE sql AS 'DELETE FROM items';",
        'CREATE TRIGGER t AFTER INSERT ON notes FOR EACH ROW EXECUTE FUNCTION wipe();',
      ]),
    ).toEqual([
      '0002_m.sql: SECURITY DEFINER function wipe touches a scope table through purge_all — it runs with the rights of its owner: the policies are applied to the owner, not to the caller, and an owner that bypasses them opens the rows of all scopes',
    ]);
    expect(
      check([
        "CREATE FUNCTION greeting() RETURNS text LANGUAGE sql AS 'SELECT 1::text';",
        'CREATE FUNCTION outer_greeting() RETURNS text LANGUAGE sql SECURITY DEFINER AS $$ SELECT greeting() $$;',
      ]),
    ).toEqual([]);
  });

  it('SECURITY DEFINER with dynamic SQL or in a language whose body is not read is a violation (cannot determine = a refusal); one removed later is clean', () => {
    expect(
      check([
        "CREATE FUNCTION g() RETURNS SETOF text LANGUAGE plpgsql SECURITY DEFINER AS $$BEGIN RETURN QUERY EXECUTE 'SELECT body FROM ' || 'it' || 'ems'; END$$;",
      ]),
    ).toEqual([
      '0001_m.sql: SECURITY DEFINER function g — dynamic SQL or a body in a language the gate does not read: whether it touches the scope tables cannot be determined',
    ]);
    expect(
      check(["CREATE FUNCTION native() RETURNS int LANGUAGE c SECURITY DEFINER AS 'scope_ext', 'native';"]),
    ).toEqual([
      '0001_m.sql: SECURITY DEFINER function native — dynamic SQL or a body in a language the gate does not read: whether it touches the scope tables cannot be determined',
    ]);
    expect(
      check([
        "CREATE FUNCTION py() RETURNS int LANGUAGE plpython3u SECURITY DEFINER AS 'return 1';",
        'DROP FUNCTION py();',
      ]),
    ).toEqual([]);
    expect(
      check([
        "CREATE FUNCTION g() RETURNS SETOF text LANGUAGE plpgsql SECURITY DEFINER AS $$BEGIN RETURN QUERY EXECUTE 'SELECT 1'; END$$;",
        "CREATE OR REPLACE FUNCTION g() RETURNS SETOF text LANGUAGE plpgsql AS $$BEGIN RETURN QUERY EXECUTE 'SELECT 1'; END$$;",
      ]),
    ).toEqual([]);
  });

  it('ALTER FUNCTION … OWNER TO: functions outside the migrations or with owner rights over the scope are a violation; functions with the caller rights are clean', () => {
    expect(check(['ALTER FUNCTION unknown_fn(int) OWNER TO postgres;'])).toEqual([
      '0001_m.sql: ALTER FUNCTION unknown_fn OWNER TO — the function was not created in these migrations: whether it runs with owner rights over scope data cannot be determined',
    ]);
    expect(
      check([
        "CREATE FUNCTION bodies() RETURNS SETOF text LANGUAGE sql AS 'SELECT body FROM items';",
        'ALTER FUNCTION public.bodies() OWNER TO postgres;',
      ]),
    ).toEqual([]);
    expect(
      check([
        "CREATE FUNCTION bodies() RETURNS SETOF text LANGUAGE sql AS 'SELECT body FROM items';",
        'CREATE FUNCTION outer_bodies() RETURNS SETOF text LANGUAGE sql SECURITY DEFINER AS $$ SELECT * FROM bodies() $$;',
        'ALTER FUNCTION outer_bodies() OWNER TO postgres;',
      ]),
    ).toEqual([
      '0003_m.sql: ALTER FUNCTION outer_bodies OWNER TO — a SECURITY DEFINER function touches a scope table: the new owner decides whether it passes the policies',
      '0002_m.sql: SECURITY DEFINER function outer_bodies touches a scope table through bodies — it runs with the rights of its owner: the policies are applied to the owner, not to the caller, and an owner that bypasses them opens the rows of all scopes',
    ]);
  });

  it('EXPLAIN ANALYZE executes the statement: a materialized view and CREATE TABLE … AS under it are violations; EXPLAIN without ANALYZE is clean', () => {
    expect(check(['EXPLAIN ANALYZE CREATE MATERIALIZED VIEW mv AS SELECT * FROM items;'])).toEqual([
      silent('CREATE MATERIALIZED VIEW'),
      '0001_m.sql: the materialized view mv over scope data — it has no RLS, REFRESH stores the rows visible to whoever refreshed it, for everyone',
    ]);
    expect(check(['EXPLAIN (ANALYZE, BUFFERS) CREATE TABLE items_copy AS SELECT * FROM items;'])).toEqual([
      silent('CREATE TABLE'),
      '0001_m.sql: CREATE TABLE items_copy is not parsed (AS, LIKE, OF) — whether it has the column project_id cannot be determined; add the table to the scope list or to notScoped with a reason',
    ]);
    expect(
      check(['EXPLAIN (ANALYZE TRUE) CREATE MATERIALIZED VIEW mv AS SELECT * FROM items;']),
    ).toHaveLength(2);
    expect(
      check([
        'EXPLAIN CREATE TABLE items_copy AS SELECT * FROM items;',
        'EXPLAIN (ANALYZE false, COSTS off) CREATE MATERIALIZED VIEW mv AS SELECT * FROM items;',
        'EXPLAIN VERBOSE SELECT * FROM items;',
      ]),
    ).toEqual([]);
  });

  it('a search_path that moves names without a schema into another schema is a violation; a path to public and a reset are clean', () => {
    const moved =
      '0001_m.sql: search_path without public first — the server resolves names without a schema not in public, while the gate reads them as public; write the schema explicitly';
    expect(check(['CREATE SCHEMA shadow;', 'SET search_path TO shadow;', INIT], 'SELECT 1;')).toEqual([
      moved.replace('0001', '0002'),
    ]);
    expect(check(["SELECT set_config('search_path', 'shadow', false);"])).toEqual([moved]);
    expect(check(['ALTER DATABASE app SET search_path = shadow, public;'])).toEqual([moved]);
    expect(check(['ALTER ROLE app IN DATABASE app SET search_path TO shadow;'])).toEqual([moved]);
    expect(
      check([
        'SET search_path TO public;',
        'SET LOCAL search_path = "$user", public;',
        'SET search_path TO public, extensions;',
        'RESET search_path;',
        'SET search_path TO DEFAULT;',
      ]),
    ).toEqual([]);
  });

  it('GRANT EXECUTE on server file reading functions is a violation; on an own function it is clean', () => {
    const file = (name: string): string =>
      `0001_m.sql: GRANT EXECUTE ON ${name} — a server file reading function reads table files past RLS`;
    expect(check(['GRANT EXECUTE ON FUNCTION pg_read_binary_file(text) TO app;'])).toEqual([
      file('pg_read_binary_file'),
    ]);
    expect(check(['GRANT ALL ON FUNCTION pg_catalog.lo_import(text), now() TO app;'])).toEqual([
      file('lo_import'),
    ]);
    expect(check(['GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_catalog TO app;'])).toEqual([
      file('ALL FUNCTIONS IN SCHEMA pg_catalog'),
    ]);
    expect(
      check([
        "CREATE FUNCTION now_utc() RETURNS timestamptz LANGUAGE sql AS 'SELECT now()';",
        'GRANT EXECUTE ON FUNCTION now_utc() TO app;',
        'GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app;',
      ]),
    ).toEqual([]);
  });

  it('CREATEROLE is a violation (below Postgres 16 it grants membership in any role); NOCREATEROLE is clean', () => {
    expect(check(['CREATE ROLE admins NOLOGIN CREATEROLE;', 'ALTER ROLE app WITH CREATEROLE;'])).toEqual([
      '0001_m.sql: a role with CREATEROLE — below Postgres 16 it grants itself membership in any role without superuser rights (including the cross-scope access role)',
      '0002_m.sql: a role with CREATEROLE — below Postgres 16 it grants itself membership in any role without superuser rights (including the cross-scope access role)',
    ]);
    expect(check(['CREATE ROLE readers NOLOGIN NOCREATEROLE;'])).toEqual([]);
  });
});
