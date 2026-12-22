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
 * What a statement means depends on the rest of the history: a view, a rule or a routine may be older than the scope
 * column of its table, and a later statement may take away what an earlier one created.
 */
describe('migrationScopeViolations: the history as a whole', () => {
  const NOTES = 'CREATE TABLE notes (id int PRIMARY KEY, body text);';
  const wide = scopeOf('items', 'notes');
  const ADOPT = `ALTER TABLE notes ADD COLUMN project_id uuid;\n${scopePolicySql(wide, { tables: ['notes'] })}`;

  it.each([
    ['view', 'CREATE VIEW v AS SELECT * FROM notes;', /the view v over scope data/],
    ['materialized view', 'CREATE MATERIALIZED VIEW v AS SELECT * FROM notes;', /the materialized view v/],
    ['rule', 'CREATE RULE r AS ON DELETE TO notes DO INSTEAD NOTHING;', /the rule r on notes/],
    [
      'SECURITY DEFINER function',
      "CREATE FUNCTION f() RETURNS SETOF notes LANGUAGE sql SECURITY DEFINER AS 'SELECT * FROM notes';",
      /SECURITY DEFINER function over a scope table \(f\)/,
    ],
  ])(
    'a %s created before its table got the scope column is a violation; without the column it is clean',
    (_kind, sql, expected) => {
      expect(judge(wide, `${NOTES}\n${sql}`, ADOPT).join('\n')).toMatch(expected);
      expect(verdict(`${NOTES}\n${sql}`)).toEqual([]);
    },
  );

  it('a view follows its table through a rename and is judged by the new name', () => {
    expect(
      judge(
        wide,
        `CREATE TABLE old (id int);\nCREATE VIEW v AS SELECT * FROM old;\nALTER TABLE old RENAME TO notes;`,
        ADOPT,
      ).join('\n'),
    ).toMatch(/the view v over scope data/);
  });

  it('partitions and INHERITS children get the scope column of the parent; a detached partition does not', () => {
    const parent =
      'CREATE TABLE notes (id int, at date) PARTITION BY RANGE (at);\nCREATE TABLE notes_1 PARTITION OF notes DEFAULT;';
    expect(judge(wide, parent, ADOPT).join('\n')).toMatch(/notes_1/);
    expect(judge(wide, `${NOTES}\nCREATE TABLE child () INHERITS (notes);`, ADOPT).join('\n')).toMatch(
      /child/,
    );
    expect(judge(wide, parent, `ALTER TABLE notes DETACH PARTITION notes_1;\n${ADOPT}`)).toEqual([]);
  });

  it('overloads are separate routines: one does not hide another, and DROP takes away the one it names', () => {
    const opaque =
      "CREATE FUNCTION f(q text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS 'BEGIN EXECUTE q; END';";
    const plain = "CREATE FUNCTION f(q int) RETURNS int LANGUAGE sql AS 'SELECT 1';";
    expect(verdict(`${opaque}\n${plain}`)).toHaveLength(1);
    expect(verdict(`${opaque}\n${plain}\nDROP FUNCTION f(int);`)).toHaveLength(1);
    expect(verdict(`${opaque}\n${plain}\nDROP FUNCTION f(text);`)).toEqual([]);
    // Which overload is meant is not known: nothing is taken away.
    expect(verdict(`${opaque}\n${plain}\nDROP FUNCTION f(some_domain);`)).toHaveLength(1);
    const replaced = "CREATE OR REPLACE FUNCTION f(q text) RETURNS void LANGUAGE sql AS 'SELECT 1';";
    expect(verdict(`${opaque}\n${replaced}`)).toEqual([]);
    // OR REPLACE with other arguments creates a second routine; the first stays.
    expect(verdict(`${opaque}\n${plain.replace('CREATE', 'CREATE OR REPLACE')}`)).toHaveLength(1);
  });

  it('ALTER ROUTINE gives and takes the owner rights like ALTER FUNCTION', () => {
    const f = "CREATE FUNCTION f() RETURNS bigint LANGUAGE sql AS 'SELECT count(*) FROM items';";
    expect(verdict(f)).toEqual([]);
    expect(verdict(`${f}\nALTER ROUTINE f() SECURITY DEFINER;`)).toHaveLength(1);
    expect(verdict(`${f}\nALTER ROUTINE f() SECURITY DEFINER;\nALTER ROUTINE f SECURITY INVOKER;`)).toEqual(
      [],
    );
  });

  it('security_invoker of a view changes through ALTER TABLE too; a renamed or moved view stays known', () => {
    const invoker = 'CREATE VIEW v WITH (security_invoker = true) AS SELECT * FROM items;';
    expect(verdict(invoker)).toEqual([]);
    expect(verdict(`${invoker}\nALTER TABLE v RESET (security_invoker);`)).toHaveLength(1);
    const owner = 'CREATE VIEW v AS SELECT * FROM items;';
    expect(verdict(`${owner}\nALTER TABLE v SET (security_invoker = true);`)).toEqual([]);
    expect(
      verdict(`${owner}\nCREATE SCHEMA s;\nALTER VIEW v SET SCHEMA s;\nALTER VIEW s.v RENAME TO w;`).join(),
    ).toMatch(/the view s\.w /);
    expect(verdict(`${owner}\nALTER VIEW v RENAME TO w;\nDROP VIEW w;`)).toEqual([]);
  });

  it('ALTER TABLE IF EXISTS does not create the table for a later CREATE TABLE IF NOT EXISTS', () => {
    expect(
      verdict(
        'ALTER TABLE IF EXISTS leak ADD COLUMN body text;\nCREATE TABLE IF NOT EXISTS leak (id int, project_id uuid);',
      ).join('\n'),
    ).toMatch(/leak/);
  });

  it('DROP COLUMN of the scope column drops the policy with it: the column added again is not protected', () => {
    const again =
      'ALTER TABLE items DROP COLUMN project_id CASCADE;\nALTER TABLE items ADD COLUMN project_id uuid;';
    expect(verdict(again).join('\n')).toMatch(/items .*policy scope_app_project_id/);
    expect(verdict(`${again}\n${scopePolicySql(scope)}`)).toEqual([]);
  });

  it('a dropped object is not judged: a view with its table or schema, a foreign key with its column', () => {
    const dict = 'CREATE TABLE dict (id int PRIMARY KEY);';
    const child = `CREATE TABLE children (id int PRIMARY KEY, project_id uuid NOT NULL, parent_id int REFERENCES items (id));\n${scopePolicySql(scopeOf('children'))}`;
    const both = scopeOf('items', 'children');
    expect(judge(both, child).join('\n')).toMatch(/foreign key/i);
    expect(judge(both, child, 'ALTER TABLE children DROP COLUMN parent_id;')).toEqual([]);
    expect(
      judge(
        both,
        child,
        'ALTER TABLE children RENAME CONSTRAINT children_parent_id_fkey TO parent;\nALTER TABLE children DROP CONSTRAINT parent;',
      ),
    ).toEqual([]);
    expect(
      verdict(
        `${dict}\nCREATE VIEW v AS SELECT i.id FROM dict d JOIN items i ON i.id = d.id;\nDROP TABLE dict CASCADE;`,
      ),
    ).toEqual([]);
    expect(
      verdict('CREATE SCHEMA s;\nCREATE VIEW s.v AS SELECT * FROM items;\nDROP SCHEMA s CASCADE;'),
    ).toEqual([]);
  });

  it('a renamed schema carries its tables: the scope list names them in the new one', () => {
    const history = `CREATE SCHEMA a;\nCREATE TABLE a.notes (id int, project_id uuid);\n${scopePolicySql(scopeOf('a.notes'))}\nALTER SCHEMA a RENAME TO b;`;
    expect(judge(scopeOf('items', 'b.notes'), history)).toEqual([]);
    expect(judge(scopeOf('items'), history).join('\n')).toMatch(/b\.notes/);
  });

  it('notScoped takes a plain view with a reason', () => {
    const files = [BASE, 'CREATE VIEW v AS SELECT count(*) FROM items;'].map((sql, index) => ({
      name: `000${index}.sql`,
      sql,
    }));
    const reason = 'the total is read only by the maintenance role';
    expect(migrationScopeViolations(scope, files, { notScoped: { v: reason } }).violations).toEqual([]);
    expect(migrationScopeViolations(scope, files).violations).toHaveLength(1);
  });
});
