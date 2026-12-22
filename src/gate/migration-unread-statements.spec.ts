import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import { migrationScopeViolations } from './migration-scope-violations';

const scopeOf = (...tables: string[]) =>
  defineProjectScope({ setting: 'app.project_id', column: 'project_id', columnType: 'uuid', tables });
const scope = scopeOf('items');
/** `items` as the first migration of every history below: created and protected. */
const BASE = `CREATE TABLE items (id int PRIMARY KEY, project_id uuid NOT NULL, body text);\n${scopePolicySql(scope)}`;
const judge = (over: ReturnType<typeof scopeOf>, ...later: string[]): readonly string[] =>
  migrationScopeViolations(
    over,
    [BASE, ...later].map((sql, index) => ({ name: `000${index}.sql`, sql })),
  ).violations;
const verdict = (...later: string[]): readonly string[] => judge(scope, ...later);

/**
 * "Did not read" is not "nothing to judge": a statement about a table, a view, a policy, a rule, a routine or a
 * schema that no pattern takes is a violation, and so is a text the server would not get as written.
 */
describe('migrationScopeViolations: statements in another wording, and those it cannot read', () => {
  it('the base history is clean: every violation below comes from the added statement', () => {
    expect(verdict()).toEqual([]);
  });

  it.each([
    ['ALTER TABLE items DISABLE ROW LEVEL SECURITY;', /items .*ENABLE ROW LEVEL SECURITY/],
    ['ALTER TABLE app.public.items DISABLE ROW LEVEL SECURITY;', /items .*ENABLE ROW LEVEL SECURITY/],
    ['-- a note\rALTER TABLE items DISABLE ROW LEVEL SECURITY;', /items .*ENABLE ROW LEVEL SECURITY/],
    [
      'CREATE INDEX a ON items (body)\n--> statement-breakpoint\nALTER TABLE items DISABLE ROW LEVEL SECURITY',
      /items .*ENABLE ROW LEVEL SECURITY/,
    ],
    ['CREATE TABLE \u00e9coles (id int, project_id uuid);', /\u00e9coles/],
    ['CREATE TABLE leak ("size)" int, project_id uuid);', /leak/],
    ['CREATE TABLE copy (id) AS SELECT id, project_id FROM items;', /copy is not parsed/],
    ['CREATE FOREIGN TABLE remote (id int, project_id uuid) SERVER s;', /remote: a foreign table/],
    ['IMPORT FOREIGN SCHEMA far LIMIT TO (remote) FROM SERVER s INTO public;', /remote is not parsed/],
    ['IMPORT FOREIGN SCHEMA far FROM SERVER s INTO public;', /without LIMIT TO/],
    ["SET SCHEMA 'shadow';", /search_path/],
    [`SET "search_path" TO shadow;`, /search_path/],
    ['DROP OWNED BY app;', /DROP OWNED/],
    ['ALTER POLICY ON items;', /did not read the statement/],
    ['ALTER TABLE items SUSPEND ROW LEVEL SECURITY;', /did not read this action/],
    ['CREATE SCHEMA shadow CREATE TABLE leak (id int);', /CREATE SCHEMA with elements/],
    ['ALTER SCHEMA public VERSION 2;', /did not read the statement/],
    ['CREATE RULE r AS items DO INSTEAD NOTHING;', /did not read the statement/],
    ['\\set ON_ERROR_STOP on\nSELECT 1;', /SQL not parsed \(a psql meta-command/],
    [`ALTER TABLE \${schema}.items DISABLE ROW LEVEL SECURITY;`, /SQL not parsed \(a \$\{…\} placeholder/],
    [`ALTER TABLE "\${schema}".items DISABLE ROW LEVEL SECURITY;`, /SQL not parsed \(a placeholder/],
    ["SELECT 'a --> statement-breakpoint b';", /SQL not parsed \(--> statement-breakpoint inside/],
  ])('a violation: %s', (sql, expected) => {
    expect(verdict(sql).join('\n')).toMatch(expected);
  });

  it.each([
    'CREATE INDEX a ON items (body)\n--> statement-breakpoint\nCREATE INDEX b ON items (id)',
    'CREATE TABLE \u00e9coles (id int);',
    'CREATE TABLE plain ("size)" int, "a, b" text);',
    'CREATE FOREIGN TABLE remote (id int) SERVER s;',
    'SELECT $\u00e9$; ALTER TABLE items DISABLE ROW LEVEL SECURITY; $\u00e9$;',
    `CREATE FUNCTION f("security definer" int) RETURNS bigint LANGUAGE sql AS 'SELECT count(*) FROM items';`,
    `SELECT '\${schema} \\\\ is only text';`,
    "SELECT pg_catalog.set_config('search_path', '', false);\nCREATE TABLE public.dict (id int);",
    'SET standard_conforming_strings = on;\nCREATE TABLE public.dict (id int);',
    'CREATE ROLE replication LOGIN;',
    'ALTER ROLE superuser RENAME TO boss;',
    'ALTER SCHEMA public OWNER TO boss;',
    'CREATE SCHEMA shadow; DROP SCHEMA shadow CASCADE;',
    'ALTER TABLE items ALTER COLUMN body SET NOT NULL, ADD CONSTRAINT c CHECK (id > 0), VALIDATE CONSTRAINT c;',
    'ALTER TABLE items OWNER TO boss; ALTER TABLE items REPLICA IDENTITY FULL; ALTER TABLE items SET (fillfactor = 70);',
    "CREATE FUNCTION f(a int) RETURNS int LANGUAGE sql AS 'SELECT 1'; ALTER FUNCTION f(int) STABLE; DROP FUNCTION f(int);",
    'ALTER TABLE IF EXISTS gone ADD COLUMN body text;',
  ])('a legitimate twin is clean: %s', (sql) => {
    expect(verdict(sql)).toEqual([]);
  });

  it('notScoped takes a foreign table with a reason', () => {
    const files = [BASE, 'CREATE FOREIGN TABLE remote (id int, project_id uuid) SERVER s;'].map(
      (sql, index) => ({
        name: `000${index}.sql`,
        sql,
      }),
    );
    const reason = 'only the maintenance role may read this remote table';
    expect(migrationScopeViolations(scope, files, { notScoped: { remote: reason } }).violations).toEqual([]);
  });
});
