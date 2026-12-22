import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import { migrationScopeViolations } from './migration-scope-violations';

const scopeOf = (...tables: string[]) =>
  defineProjectScope({ setting: 'app.project_id', column: 'project_id', columnType: 'uuid', tables });
const scope = scopeOf('items');
const BASE = `CREATE TABLE items (id uuid, project_id uuid NOT NULL, status text, PRIMARY KEY (project_id, id));\n${scopePolicySql(scope)}`;
const judge = (over: ReturnType<typeof scopeOf>, base: string, ...later: string[]): readonly string[] =>
  migrationScopeViolations(
    over,
    [base, ...later].map((sql, index) => ({ name: `000${index}.sql`, sql })),
  ).violations;
const DEFINER =
  'CREATE FUNCTION f(a uuid) RETURNS bigint LANGUAGE sql SECURITY DEFINER AS $$ SELECT count(*) FROM items $$;';

describe('migrationScopeViolations: a history that leaves a hole is refused', () => {
  it('the policy follows its column through RENAME COLUMN; a new column of the old name is not protected', () => {
    const swap =
      'ALTER TABLE items ADD COLUMN project_uuid uuid; ALTER TABLE items RENAME COLUMN project_id TO project_id_old; ALTER TABLE items RENAME COLUMN project_uuid TO project_id;';
    expect(judge(scope, BASE, swap)).not.toEqual([]);
    expect(judge(scope, BASE, `${swap} ALTER TABLE items DROP COLUMN project_id_old CASCADE;`)).not.toEqual(
      [],
    );
  });

  it('names of a SECURITY DEFINER body are looked up in the search_path of the routine', () => {
    const app = scopeOf('app.items');
    const base = `CREATE SCHEMA app; CREATE TABLE app.items (id uuid, project_id uuid NOT NULL);\n${scopePolicySql(app)}`;
    const body = 'AS $$ SELECT count(*) FROM items $$;';
    expect(
      judge(
        app,
        base,
        `CREATE FUNCTION app.f() RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path = app, pg_temp ${body}`,
      ),
    ).not.toEqual([]);
    expect(
      judge(
        app,
        base,
        `CREATE FUNCTION app.f() RETURNS bigint LANGUAGE sql SECURITY DEFINER ${body} ALTER FUNCTION app.f() SET search_path = app, pg_temp;`,
      ),
    ).not.toEqual([]);
  });

  it.each(['f(integer)', 'f()', 'f(uuid, text)'])(
    'DROP FUNCTION IF EXISTS %s does not drop f(uuid)',
    (signature) => {
      expect(judge(scope, BASE, DEFINER, `DROP FUNCTION IF EXISTS ${signature};`)).not.toEqual([]);
    },
  );

  it('dropping an unrelated table named like a CTE or a compared column does not drop the view', () => {
    expect(
      judge(
        scope,
        BASE,
        'CREATE TABLE recent (id uuid); CREATE VIEW v AS WITH recent AS (SELECT id FROM items) SELECT * FROM recent;',
        'DROP TABLE recent;',
      ),
    ).not.toEqual([]);
    expect(
      judge(
        scope,
        BASE,
        'CREATE TABLE recent (id uuid); CREATE VIEW v AS WITH recent ("id (old)") AS (SELECT id FROM items) SELECT * FROM recent;',
        'DROP TABLE recent CASCADE;',
      ),
    ).not.toEqual([]);
  });

  it('CREATE TABLE of a table that the history has already used does not drop the views that read it', () => {
    expect(
      judge(
        scope,
        BASE,
        'ALTER TABLE IF EXISTS ext ADD COLUMN note text; CREATE VIEW v AS SELECT items.id FROM items, ext;',
        'CREATE TABLE IF NOT EXISTS ext (id int);',
      ),
    ).not.toEqual([]);
  });

  it('a placeholder glued to a word, and one in the body of a SECURITY DEFINER routine', () => {
    const app = defineProjectScope({
      setting: 'app.project_id',
      column: 'project_id',
      columnType: 'uuid',
      tables: ['app.items'],
      maintenanceRole: 'app_prod_maintenance',
    });
    const base = `CREATE SCHEMA app; CREATE TABLE app.items (id uuid, project_id uuid NOT NULL);\n${scopePolicySql(app)}`;
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the text of a Flyway migration
    expect(judge(app, base, 'GRANT app_${env}_maintenance TO web;')).not.toEqual([]);
    expect(
      judge(
        app,
        base,
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the text of a Flyway migration
        'CREATE FUNCTION f() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS $$ SELECT count(*) FROM ${schema}.items $$;',
      ),
    ).not.toEqual([]);
  });

  it('a data change through a security_invoker view, and CREATE TABLE AS that reads a forced table', () => {
    const view = 'CREATE VIEW v WITH (security_invoker = true) AS SELECT * FROM items;';
    expect(judge(scope, BASE, `${view} UPDATE v SET status = 'x';`)).not.toEqual([]);
    expect(
      migrationScopeViolations(
        scope,
        [
          { name: '1.sql', sql: BASE },
          { name: '2.sql', sql: 'CREATE TABLE totals AS SELECT count(*) AS n FROM items;' },
        ],
        { notScoped: { totals: 'an aggregate without rows of a scope' } },
      ).violations,
    ).not.toEqual([]);
  });

  it('a byte order mark before CREATE FUNCTION … BEGIN ATOMIC', () => {
    expect(
      judge(
        scope,
        BASE,
        '\ufeffCREATE FUNCTION f() RETURNS bigint LANGUAGE sql SECURITY DEFINER BEGIN ATOMIC SELECT 1; SELECT count(*) FROM items; END;',
      ),
    ).not.toEqual([]);
  });

  it('a listed table without the maintenance policy, with maintenanceRole set', () => {
    const withRole = defineProjectScope({
      setting: 'app.project_id',
      column: 'project_id',
      columnType: 'uuid',
      tables: ['items'],
      maintenanceRole: 'app_maintenance',
    });
    expect(judge(withRole, BASE)).not.toEqual([]);
  });

  it('a SECURITY DEFINER routine that fires a trigger whose function reads scope data', () => {
    expect(
      judge(
        scope,
        BASE,
        'CREATE TABLE q (id int); CREATE FUNCTION t() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM 1 FROM items; RETURN NEW; END $$; CREATE TRIGGER tt AFTER INSERT ON q FOR EACH ROW EXECUTE FUNCTION t(); CREATE FUNCTION b() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ INSERT INTO q VALUES (1) $$;',
      ),
    ).not.toEqual([]);
  });
});

describe('migrationScopeViolations: a correct history is accepted', () => {
  it('a pg_dump baseline of a database protected by the package', () => {
    const column = "(project_id = (NULLIF(current_setting('app.project_id'::text, true), ''::text))::uuid)";
    const dump = `SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
CREATE TABLE public.items (id uuid NOT NULL, project_id uuid NOT NULL, status text);
ALTER TABLE ONLY public.items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
CREATE POLICY ${scope.policyName} ON public.items USING (${column}) WITH CHECK (${column});`;
    expect(judge(scope, dump)).toEqual([]);
  });

  it('DROP CONSTRAINT … CASCADE of the primary key takes away the old foreign keys', () => {
    const old = `CREATE TABLE items (id uuid, project_id uuid NOT NULL, CONSTRAINT items_pkey PRIMARY KEY (id)); CREATE TABLE c (id uuid, item_id uuid REFERENCES items (id));\n${scopePolicySql(scope)}`;
    expect(
      judge(
        scope,
        old,
        'ALTER TABLE items DROP CONSTRAINT items_pkey CASCADE; ALTER TABLE items ADD PRIMARY KEY (project_id, id);',
      ),
    ).toEqual([]);
  });

  it('a column named like a scope table in a data change of another table', () => {
    expect(
      judge(scope, BASE, 'CREATE TABLE stats (id int, items int); UPDATE stats SET items = 0 WHERE id = 1;'),
    ).toEqual([]);
  });

  it.each([
    'SELECT i.id FROM (public.items i JOIN public.b ON ((b.id = i.id)))',
    'SELECT i.id FROM b, items i',
  ])('a view dropped by DROP TABLE … CASCADE: %s', (query) => {
    expect(
      judge(
        scope,
        BASE,
        `CREATE TABLE b (id uuid); CREATE VIEW v AS ${query};`,
        'DROP TABLE items CASCADE;',
        BASE,
      ),
    ).toEqual([]);
  });

  it('CREATE OR REPLACE FUNCTION with the type written with its schema once', () => {
    expect(
      judge(
        scope,
        BASE,
        'CREATE FUNCTION f(a public.kind) RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 FROM items $$;',
        'CREATE OR REPLACE FUNCTION f(a kind) RETURNS int LANGUAGE sql AS $$ SELECT 1 FROM items $$;',
      ),
    ).toEqual([]);
  });

  it('an allowance keyed with the public schema, as the scope list accepts it', () => {
    expect(
      migrationScopeViolations(
        scope,
        [{ name: '1.sql', sql: `${BASE} CREATE VIEW v AS SELECT * FROM items;` }],
        { notScoped: { 'public.v': 'a report for administrators only' } },
      ).violations,
    ).toEqual([]);
  });
});

describe('migrationScopeViolations: the legitimate twins of later statements', () => {
  const maintained = defineProjectScope({
    setting: 'app.project_id',
    column: 'project_id',
    columnType: 'uuid',
    tables: ['items'],
    maintenanceRole: 'ops',
  });
  const plain = 'CREATE TABLE items (id uuid, project_id uuid NOT NULL);\n';

  it('a maintenance role added later: its policies alone; the role renamed; the scope column of a partitioned table renamed there and back', () => {
    const later = scopePolicySql(maintained, { policies: 'maintenance' });
    expect(judge(maintained, plain + scopePolicySql(scope), later)).toEqual([]);
    const before = scopePolicySql(maintained).replaceAll('"ops"', '"ops_old"');
    expect(judge(maintained, plain + before)).not.toEqual([]);
    expect(judge(maintained, plain + before, 'ALTER ROLE ops_old RENAME TO ops;')).toEqual([]);
    const partitioned = `CREATE TABLE items (id uuid, project_id uuid NOT NULL) PARTITION BY HASH (project_id); CREATE TABLE items_0 PARTITION OF items FOR VALUES WITH (MODULUS 1, REMAINDER 0);\n${scopePolicySql(scope)}\n${scopePolicySql(scope, { tables: ['items_0'] })}`;
    const there = 'ALTER TABLE items RENAME COLUMN project_id TO old;';
    expect(judge(scope, partitioned, there)).not.toEqual([]);
    expect(judge(scope, partitioned, `${there} ALTER TABLE items RENAME COLUMN old TO project_id;`)).toEqual(
      [],
    );
  });

  it('a partition without the maintenance policy is named; the startup check refuses it too', () => {
    const base = `CREATE TABLE items (id uuid, project_id uuid NOT NULL) PARTITION BY HASH (project_id); CREATE TABLE items_0 PARTITION OF items FOR VALUES WITH (MODULUS 1, REMAINDER 0);\n${scopePolicySql(maintained)}\n${scopePolicySql(scope, { tables: ['items_0'] })}`;
    expect(judge(maintained, base)).toEqual([expect.stringContaining('items_0: no policy')]);
  });

  it('a routine with a path of its own: pg_catalog and an empty one add no reading; a harmless placeholder in a string', () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a text template in a string of the body
    const body = "AS $$ SELECT count(*) FROM stats WHERE t = 'hello ${name}' $$;";
    for (const path of ["''", 'pg_catalog, pg_temp', 'public', 'app, pg_temp']) {
      expect(
        judge(
          scope,
          BASE,
          `CREATE FUNCTION f() RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path = ${path} ${body}`,
        ),
      ).toEqual([]);
    }
  });

  it('DROP FUNCTION IF EXISTS of the same signature in another spelling, ALTER FUNCTION without IF EXISTS', () => {
    for (const [declared, dropped] of [
      ['a public.citext, OUT total int', 'f(citext)'],
      ['a dec, b float(24)', 'f(numeric, real)'],
      ['p_default int DEFAULT 5', 'f(p_default integer)'],
      ['VARIADIC ids uuid[]', 'f(uuid[])'],
      ['total OUT int, a uuid', 'f(uuid)'],
    ] as const) {
      const create = DEFINER.replace('f(a uuid)', `f(${declared})`);
      expect([declared, judge(scope, BASE, create, `DROP FUNCTION IF EXISTS ${dropped};`)]).toEqual([
        declared,
        [],
      ]);
    }
    const create = DEFINER.replace('f(a uuid)', 'f(a timestamp with time zone)');
    expect(judge(scope, BASE, create, 'DROP FUNCTION IF EXISTS f(time with time zone);')).not.toEqual([]);
  });

  it('DROP CONSTRAINT: a second unique key over the same columns keeps the foreign key; without CASCADE nothing goes', () => {
    const child = 'CREATE TABLE c (id uuid, item_id uuid REFERENCES items (id));';
    const both = `CREATE TABLE items (id uuid UNIQUE, project_id uuid NOT NULL, PRIMARY KEY (id)); ${child}\n${scopePolicySql(scope)}`;
    expect(judge(scope, both, 'ALTER TABLE items DROP CONSTRAINT items_id_key CASCADE;')).not.toEqual([]);
    expect(
      judge(
        scope,
        both,
        'ALTER TABLE items DROP CONSTRAINT items_id_key CASCADE, DROP CONSTRAINT items_pkey CASCADE;',
      ),
    ).toEqual([]);
    const index = `CREATE TABLE items (id uuid, project_id uuid NOT NULL); CREATE UNIQUE INDEX items_id ON items (id); ${child}\n${scopePolicySql(scope)}`;
    expect(judge(scope, index)).not.toEqual([]);
    expect(judge(scope, index, 'DROP INDEX items_id CASCADE;')).toEqual([]);
  });

  it('a generated name longer than 63 bytes is the one the server cuts', () => {
    const column = 'the_identifier_of_the_item_this_row_was_copied_from_in_2019';
    const child = `CREATE TABLE copies (${column} uuid REFERENCES items (id));`;
    expect(judge(scope, BASE, child)).not.toEqual([]);
    expect(
      judge(scope, BASE, child, `ALTER TABLE copies DROP CONSTRAINT copies_${column.slice(0, 51)}_fkey;`),
    ).toEqual([]);
    // Bytes, not characters: `\u00e9` takes two.
    const accented = '\u00e9'.repeat(30);
    expect(
      judge(
        scope,
        BASE,
        `CREATE TABLE copies (${accented} uuid REFERENCES items (id));`,
        `ALTER TABLE copies DROP CONSTRAINT copies_${accented.slice(0, 25)}_fkey;`,
      ),
    ).toEqual([]);
  });

  it('triggers: another event, a dropped trigger and a renamed table; a definer that fires none is clean', () => {
    const table = 'CREATE TABLE q (id int);';
    const reader =
      'CREATE FUNCTION t() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM 1 FROM items; RETURN NEW; END $$;';
    const trigger = (event: string): string =>
      `CREATE TRIGGER tt AFTER ${event} ON q FOR EACH ROW EXECUTE FUNCTION t();`;
    const writer = (name: string): string =>
      `CREATE FUNCTION b() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ INSERT INTO ${name} VALUES (1) $$;`;
    const start = `${table} ${reader}`;
    expect(judge(scope, BASE, `${start} ${trigger('UPDATE OF id OR INSERT')} ${writer('q')}`)).toHaveLength(
      1,
    );
    expect(judge(scope, BASE, `${start} ${trigger('DELETE')} ${writer('q')}`)).toEqual([]);
    const merge =
      'CREATE FUNCTION b() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ MERGE INTO q USING s ON q.id = s.id WHEN MATCHED THEN DELETE $$;';
    expect(judge(scope, BASE, `${start} CREATE TABLE s (id int); ${merge}`)).toEqual([]);
    expect(
      judge(scope, BASE, `${start} CREATE TABLE s (id int); ${trigger('DELETE')} ${merge}`),
    ).toHaveLength(1);
    expect(
      judge(scope, BASE, `${start} ${trigger('INSERT')} ${writer('q')}`, 'DROP TRIGGER tt ON q;'),
    ).toEqual([]);
    expect(
      judge(scope, BASE, `${start} ${trigger('INSERT')} ALTER TABLE q RENAME TO r; ${writer('r')}`),
    ).toHaveLength(1);
  });

  it('a definer that truncates a parent table, reads server files; TRUNCATE without CASCADE', () => {
    const tables = `CREATE TABLE plans (id uuid PRIMARY KEY); CREATE TABLE items (id uuid, project_id uuid NOT NULL, plan_id uuid REFERENCES plans);\n${scopePolicySql(scope)}`;
    const definer = (body: string): string =>
      `CREATE FUNCTION f(p text) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ ${body} $$;`;
    expect(judge(scope, tables, definer('TRUNCATE plans RESTART IDENTITY CASCADE'))).toHaveLength(1);
    expect(judge(scope, tables, definer('TRUNCATE plans'))).toEqual([]);
    expect(judge(scope, tables, definer('SELECT pg_read_file(p)'))).toEqual([
      expect.stringContaining('reads server files'),
    ]);
  });

  it('a stored scope setting, a LEAKPROOF function; another setting and NOT LEAKPROOF are clean', () => {
    for (const sql of [
      "ALTER ROLE app SET app.project_id = '1';",
      'ALTER DATABASE app SET "app"."project_id" TO \'1\';',
      "CREATE FUNCTION g() RETURNS int LANGUAGE sql SET app.project_id = '1' AS 'SELECT 1';",
      "CREATE FUNCTION g() RETURNS int LANGUAGE sql LEAKPROOF AS 'SELECT 1';",
      "CREATE FUNCTION g() RETURNS int LANGUAGE sql AS 'SELECT 1'; ALTER FUNCTION g() LEAKPROOF;",
    ]) {
      expect([sql, judge(scope, BASE, sql)]).toEqual([sql, [expect.any(String)]]);
    }
    expect(
      judge(
        scope,
        BASE,
        "ALTER ROLE app SET app.project_ids = '1'; CREATE FUNCTION g() RETURNS int LANGUAGE sql NOT LEAKPROOF SET app.other = '1' AS 'SELECT 1';",
      ),
    ).toEqual([]);
  });

  it('data changes: a name in a SET list, setval, a counter column; a chain of views', () => {
    const start = `${BASE} CREATE TABLE stats (id int, items int); CREATE VIEW v WITH (security_invoker) AS SELECT * FROM items; CREATE VIEW w WITH (security_invoker) AS SELECT * FROM v;`;
    expect(judge(scope, start, 'INSERT INTO stats SELECT id, items FROM stats;')).toEqual([]);
    expect(judge(scope, start, 'SELECT count(*) FROM items;')).toEqual([]);
    for (const [sql, what] of [
      ["SELECT setval('s', (SELECT max(id) FROM items));", 'SELECT reads items'],
      ['DELETE FROM w;', 'DELETE on items'],
      ['UPDATE stats SET items = (SELECT count(*) FROM w);', 'UPDATE on stats reads items'],
      ['INSERT INTO stats SELECT 1 FROM w;', 'INSERT reads items'],
    ] as const) {
      expect([sql, judge(scope, start, sql)]).toEqual([sql, [expect.stringContaining(what)]]);
    }
  });

  it('two entries of one object are refused', () => {
    expect(
      migrationScopeViolations(
        scope,
        [{ name: '1.sql', sql: `${BASE} CREATE VIEW v AS SELECT * FROM items;` }],
        {
          notScoped: { 'public.v': 'a report for administrators', v: 'another reason for the same view' },
        },
      ).violations,
    ).toEqual(['notScoped: "v" and "public.v" are one object — keep one entry']);
  });
});
