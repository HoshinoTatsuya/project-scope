import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import { scopePredicateSql } from '../scope/scope-predicate-sql';
import type { MigrationScopeOptions } from '../types/migration-scope-options.type';
import type { ProjectScope } from '../types/project-scope.type';
import { migrationScopeViolations } from './migration-scope-violations';

const scopeOf = (tables: string[]): ProjectScope =>
  defineProjectScope({
    setting: 'app.project_id',
    column: 'project_id',
    columnType: SCOPE_COLUMN_TYPE.uuid,
    tables,
    maintenanceRole: 'app_maintenance',
  });

const SCOPE = scopeOf(['items']);
const INIT = `CREATE TABLE "items" ("id" serial PRIMARY KEY, "project_id" uuid NOT NULL, "body" text);\n${scopePolicySql(SCOPE)}`;
const PREDICATE = scopePredicateSql(SCOPE);
const REASON = 'an aggregate without project rows: read only by the cross-scope access role';

const check = (migrations: string[], options: MigrationScopeOptions = {}, scope: ProjectScope = SCOPE) =>
  migrationScopeViolations(
    scope,
    [INIT, ...migrations].map((sql, index) => ({ name: `000${index}_m.sql`, sql })),
    options,
  ).violations;

/**
 * Each case is a migration history after which the isolation on a live database is
 * removed or bypassed. The gate reads text — a line of defence against mistakes, not against
 * intent; but each of these forms is also written by mistake.
 */
/** A query whose result is kept reads zero rows of a forced table without a context. */
const silent = (file: string, what: string): string =>
  `${file}: ${what} reads items after FORCE ROW LEVEL SECURITY — run by a role subject to the policies and without a scope context it reads zero rows and reports no error; run it under a role that bypasses RLS or with the context of each scope, check the row counts, and add the file to dataMigrations with a reason`;

describe('migrationScopeViolations: protection bypasses', () => {
  it('control: the protection from the package (with the cross-scope access policy and the TRUNCATE revocation) is clean', () => {
    expect(check([])).toEqual([]);
  });

  const FOREIGN = ' — it is combined with the scope policy through OR and widens access';
  const MAINTENANCE = ' — the cross-scope access role sees all rows only without a scope context';

  it.each([
    [
      'a foreign permissive policy USING (true)',
      'CREATE POLICY reports ON items FOR SELECT USING (true);',
      `0001_m.sql: the permissive policy reports on items${FOREIGN}`,
    ],
    [
      'a second policy "like the cross-scope access one" for PUBLIC',
      'CREATE POLICY scope_app_project_id_maintenance2 ON items TO PUBLIC USING (true);',
      `0001_m.sql: the permissive policy scope_app_project_id_maintenance2 on items${FOREIGN}`,
    ],
    [
      'a cross-scope access policy of the previous form (USING true)',
      'DROP POLICY scope_app_project_id_maintenance ON items; CREATE POLICY scope_app_project_id_maintenance ON items TO app_maintenance USING (true) WITH CHECK (true);',
      `0001_m.sql: the policy scope_app_project_id_maintenance on items is not the one the package builds${MAINTENANCE}`,
    ],
    [
      'a cross-scope access policy for PUBLIC',
      `DROP POLICY scope_app_project_id_maintenance ON items; CREATE POLICY scope_app_project_id_maintenance ON items TO PUBLIC USING (NULLIF(current_setting('app.project_id', true), '') IS NULL) WITH CHECK (NULLIF(current_setting('app.project_id', true), '') IS NULL);`,
      `0001_m.sql: the policy scope_app_project_id_maintenance on items is not the one the package builds${MAINTENANCE}`,
    ],
  ])('%s is a violation by the end of the history', (_label, sql, message) => {
    expect(check([sql])).toEqual([message]);
  });

  it('a foreign policy removed later and a restrictive policy are clean', () => {
    expect(
      check([
        'CREATE POLICY reports ON items FOR SELECT USING (true);',
        'DROP POLICY reports ON items; CREATE POLICY narrow ON items AS RESTRICTIVE USING (id > 0);',
      ]),
    ).toEqual([]);
  });

  it('a reference hidden in a WITH CHECK literal — the policy is not the right one (the whole text is compared)', () => {
    const hidden = `DROP POLICY scope_app_project_id ON items; CREATE POLICY scope_app_project_id ON items AS PERMISSIVE FOR ALL TO PUBLIC USING (true) WITH CHECK (true OR $x$using (${PREDICATE}) with check (${PREDICATE})$x$ <> '');`;
    expect(check([hidden])).toEqual([
      '0001_m.sql: items — the scope protection is removed: no policy scope_app_project_id of the right form (the expression is not the one the package builds (USING and WITH CHECK))',
      'items is in the scope list, but by the end of the migrations the protection is not complete',
      '0001_m.sql: the policy scope_app_project_id on items is not the right one: the expression is not the one the package builds (USING and WITH CHECK); replace it by the output of scopePolicySql',
    ]);
    // An extra condition before the reference in USING: the tail "using (reference) with check (reference)" does not match.
    const prefixed = `DROP POLICY scope_app_project_id ON items; CREATE POLICY scope_app_project_id ON items USING (true OR ${PREDICATE}) WITH CHECK (${PREDICATE});`;
    expect(check([prefixed]).at(-1)).toBe(
      '0001_m.sql: the policy scope_app_project_id on items is not the right one: the expression is not the one the package builds (USING and WITH CHECK); replace it by the output of scopePolicySql',
    );
  });

  it('SELECT … INTO is a new table that the parser did not understand: in notScoped with a reason or a violation', () => {
    expect(check(['SELECT * INTO items_copy FROM items;'])).toEqual([
      silent('0001_m.sql', 'SELECT'),
      '0001_m.sql: SELECT … INTO items_copy is not parsed (a new table from a query) — whether it has the column project_id cannot be determined; add the table to the scope list or to notScoped with a reason',
    ]);
    expect(
      check(['SELECT * INTO items_copy FROM items;'], {
        notScoped: { items_copy: REASON },
        dataMigrations: { '0001_m.sql': REASON },
      }),
    ).toEqual([]);
    expect(
      check([
        'SELECT 1 AS one INTO TEMP scratch;',
        'WITH x AS (SELECT 1) INSERT INTO items (body) SELECT 1 FROM x;',
      ]),
    ).toEqual([]);
  });

  it('a materialized view over scope data is a violation; notScoped or removed later is clean', () => {
    const matview = 'CREATE MATERIALIZED VIEW items_mv AS SELECT * FROM items;';
    const run = { dataMigrations: { '0001_m.sql': REASON } };
    expect(check([matview])).toEqual([
      silent('0001_m.sql', 'CREATE MATERIALIZED VIEW'),
      '0001_m.sql: the materialized view items_mv over scope data — it has no RLS, REFRESH stores the rows visible to whoever refreshed it, for everyone',
    ]);
    expect(check([matview], { ...run, notScoped: { items_mv: REASON } })).toEqual([]);
    expect(check([matview, 'DROP MATERIALIZED VIEW items_mv;'], run)).toEqual([]);
    expect(
      check(['CREATE TABLE plain (id int); CREATE MATERIALIZED VIEW plain_mv AS SELECT * FROM plain;']),
    ).toEqual([]);
    // pg_dump creates it empty and fills it by REFRESH.
    const empty = `${matview.replace(';', '')} WITH NO DATA;`;
    expect(check([empty], { notScoped: { items_mv: REASON } })).toEqual([]);
    expect(
      check([empty, 'REFRESH MATERIALIZED VIEW CONCURRENTLY items_mv;'], { notScoped: { items_mv: REASON } }),
    ).toEqual([
      silent('0002_m.sql', 'REFRESH of items_mv').replace(
        'it reads zero rows',
        'it stores zero rows of them',
      ),
    ]);
  });

  it('a view without security_invoker is a violation; with it (in any notation) or fixed by ALTER VIEW it is clean; a chain is judged', () => {
    expect(check(['CREATE VIEW items_v AS SELECT * FROM items;'])).toEqual([
      '0001_m.sql: the view items_v over scope data without security_invoker = true — the policies are applied to its owner',
    ]);
    for (const invoker of [
      'security_invoker',
      'security_invoker = true',
      "security_invoker='on'",
      'security_barrier, security_invoker=1',
    ]) {
      expect([invoker, check([`CREATE VIEW items_v WITH (${invoker}) AS SELECT * FROM items;`])]).toEqual([
        invoker,
        [],
      ]);
    }
    expect(
      check(['CREATE VIEW items_v WITH (security_invoker = false) AS SELECT * FROM items;']),
    ).toHaveLength(1);
    expect(
      check([
        'CREATE VIEW items_v AS SELECT * FROM items;',
        'ALTER VIEW items_v SET (security_invoker = true);',
      ]),
    ).toEqual([]);
    expect(
      check([
        'CREATE VIEW items_v WITH (security_invoker) AS SELECT * FROM items;',
        'ALTER VIEW items_v RESET (security_invoker);',
      ]),
    ).toHaveLength(1);
    expect(
      check([
        'CREATE VIEW items_v WITH (security_invoker) AS SELECT * FROM items; CREATE VIEW totals AS SELECT count(*) FROM items_v;',
      ]),
    ).toEqual([
      '0001_m.sql: the view totals over scope data without security_invoker = true — the policies are applied to its owner',
    ]);
  });

  it('CREATE SCHEMA with elements, ROLLBACK, standard_conforming_strings, UESCAPE — what the parser reads differently from the server — is a violation', () => {
    expect(check(['CREATE SCHEMA shadow CREATE TABLE leak (id int, project_id uuid);'])).toEqual([
      '0001_m.sql: CREATE SCHEMA with elements (CREATE TABLE … inside) is not parsed by the gate — split it into separate statements',
    ]);
    expect(check(['CREATE SCHEMA IF NOT EXISTS archive AUTHORIZATION app;'])).toEqual([]);
    expect(
      check([
        'ALTER TABLE items NO FORCE ROW LEVEL SECURITY; BEGIN; ALTER TABLE items FORCE ROW LEVEL SECURITY; ROLLBACK;',
      ])[0],
    ).toMatch(/^0001_m\.sql: ROLLBACK in a migration/);
    const scsOff = [
      'SET standard_conforming_strings = off',
      "SELECT 'a\\''",
      'ALTER TABLE items DISABLE ROW LEVEL SECURITY',
      "SELECT 'b\\''",
    ].join(';\n');
    expect(check([scsOff])[0]).toMatch(/^0001_m\.sql: standard_conforming_strings in a migration/);
    expect(check(['CREATE TABLE leak (id int, U&"d!0061t!+000061" UESCAPE \'!\' int);'])[0]).toMatch(
      /UESCAPE/,
    );
  });

  it('the scope column with a Unicode name U&"…" is recognised (the server expands it to project_id)', () => {
    expect(check(['CREATE TABLE leak (id int, U&"proj\\0065ct_id" uuid);'])).toEqual([
      '0001_m.sql: leak gets the column project_id, but the migration does not enable ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, policy scope_app_project_id',
      'leak: the column project_id exists, but the table is not in the scope list; add it, or, for a table that is read before the scope is known (memberships of a user), name the column otherwise',
    ]);
  });

  it('SET SCHEMA moves a table away from the listed name — a violation; CREATE TABLE IF NOT EXISTS of an existing one does not reset its protection', () => {
    expect(check(['CREATE SCHEMA archive;', 'ALTER TABLE items SET SCHEMA archive;'])).toEqual([
      'items is in the scope list, but the migrations do not create it',
      'archive.items: the column project_id exists, but the table is not in the scope list; add it, or, for a table that is read before the scope is known (memberships of a user), name the column otherwise',
    ]);
    expect(
      check([
        'CREATE TABLE IF NOT EXISTS items ("id" serial PRIMARY KEY, "project_id" uuid NOT NULL, "body" text);',
      ]),
    ).toEqual([]);
  });

  it('a rule, a GRANT of the cross-scope access role and of a server file access role, BYPASSRLS, SECURITY DEFINER over a scope table are violations', () => {
    expect(
      check([
        'CREATE TABLE sink (id int);',
        'CREATE RULE wipe AS ON INSERT TO sink DO ALSO DELETE FROM items;',
      ]),
    ).toEqual([
      '0002_m.sql: the rule wipe on sink concerns scope data — it runs with the rights of the table owner; replace it with a trigger',
    ]);
    expect(
      check([
        'CREATE TABLE sink (id int);',
        'CREATE RULE wipe AS ON INSERT TO sink DO ALSO DELETE FROM items;',
        'DROP RULE wipe ON sink;',
      ]),
    ).toEqual([]);
    expect(check(['GRANT app_maintenance TO app;'])).toEqual([
      '0001_m.sql: GRANT app_maintenance — membership in the cross-scope access role, in a server file access role or in pg_read_all_data (it reads pg_statistic, with values of all scopes) removes isolation with one command',
    ]);
    expect(check(['GRANT pg_execute_server_program, reports TO app;'])).toHaveLength(1);
    expect(check(['GRANT SELECT ON items TO app_maintenance; GRANT reports TO app;'])).toEqual([]);
    expect(check(['ALTER ROLE app BYPASSRLS;'])).toEqual([
      '0001_m.sql: a role with BYPASSRLS — RLS does not apply to it',
    ]);
    expect(check(['CREATE ROLE app2 LOGIN NOSUPERUSER NOBYPASSRLS;'])).toEqual([]);
    expect(
      check([
        'CREATE FUNCTION all_items() RETURNS SETOF items LANGUAGE sql SECURITY DEFINER AS $$ SELECT * FROM items $$;',
      ]),
    ).toEqual([
      '0001_m.sql: a SECURITY DEFINER function over a scope table (all_items) — it runs with the rights of its owner: the policies are applied to the owner, not to the caller, and an owner that bypasses them opens the rows of all scopes',
    ]);
    expect(
      check([
        'CREATE FUNCTION now_utc() RETURNS timestamptz LANGUAGE sql SECURITY DEFINER AS $$ SELECT now() $$;',
      ]),
    ).toEqual([]);
    expect(check(['ALTER FUNCTION all_items() SECURITY DEFINER;'])).toHaveLength(1);
  });

  it('a foreign key to a scope table without a pair of scope columns is a violation; with a pair, fixed later or to a table outside the scope it is clean', () => {
    const scope = scopeOf(['parents', 'children']);
    const parents = `CREATE TABLE parents (id serial PRIMARY KEY, project_id uuid NOT NULL, UNIQUE (project_id, id));\n${scopePolicySql(scope, { tables: ['parents'] })}`;
    const children = (keys: string) =>
      `CREATE TABLE children (id serial PRIMARY KEY, project_id uuid NOT NULL, parent_id int NOT NULL${keys});\n${scopePolicySql(scope, { tables: ['children'] })}`;
    const run = (migrations: string[]) =>
      migrationScopeViolations(
        scope,
        migrations.map((sql, index) => ({ name: `000${index}_m.sql`, sql })),
      ).violations;
    expect(run([parents, children(' REFERENCES parents (id) ON DELETE CASCADE')])).toEqual([
      '0001_m.sql: the foreign key children_parent_id_fkey children → parents without a pair of project_id columns — the key check and cascades go past RLS; key (project_id, …) REFERENCES parents (project_id, …)',
    ]);
    expect(
      run([parents, children(', CONSTRAINT fk FOREIGN KEY (parent_id) REFERENCES parents')])[0],
    ).toContain('the foreign key fk children → parents without a pair of project_id columns — the key check');
    expect(
      run([parents, children(', FOREIGN KEY (project_id, parent_id) REFERENCES parents (project_id, id)')]),
    ).toEqual([]);
    // The scope column is in the key, but not paired with the scope column of the parent.
    expect(
      run([parents, children(', FOREIGN KEY (project_id, parent_id) REFERENCES parents (id, project_id)')]),
    ).toHaveLength(1);
    // The drizzle-kit form: a separate ALTER TABLE, the schema and the columns without a space.
    expect(
      run([
        parents,
        children(''),
        'ALTER TABLE "children" ADD CONSTRAINT "children_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."parents"("id") ON DELETE cascade;',
      ]),
    ).toEqual([
      expect.stringContaining('foreign key children_parent_fk on children is checked after FORCE'),
      expect.stringContaining('children_parent_fk children → parents without a pair of project_id columns'),
    ]);
    expect(
      run([
        parents,
        children(' REFERENCES parents (id)'),
        `ALTER TABLE children NO FORCE ROW LEVEL SECURITY;
         ALTER TABLE parents NO FORCE ROW LEVEL SECURITY;
         ALTER TABLE children DROP CONSTRAINT children_parent_id_fkey, ADD FOREIGN KEY (project_id, parent_id) REFERENCES parents (project_id, id);
         ALTER TABLE children FORCE ROW LEVEL SECURITY;
         ALTER TABLE parents FORCE ROW LEVEL SECURITY;`,
      ]),
    ).toEqual([]);
    expect(
      run([
        parents,
        children(''),
        'CREATE TABLE kinds (id int PRIMARY KEY);',
        'ALTER TABLE children ADD COLUMN kind_id int REFERENCES kinds (id);',
      ]),
    ).toEqual([]);
    expect(
      run([parents, children(''), 'ALTER TABLE children ADD COLUMN other_id int REFERENCES parents (id);']),
    ).toHaveLength(1);
  });

  it('a foreign key wrapped in DO by older drizzle-kit versions is read: a wrong one is a violation until a later migration drops it', () => {
    const scope = scopeOf(['parents', 'children']);
    const wrapped = (key: string) =>
      `DO $$ BEGIN\n ALTER TABLE "children" ADD CONSTRAINT "children_parent_fk" ${key} ON DELETE cascade ON UPDATE no action;\nEXCEPTION\n WHEN duplicate_object THEN null;\nEND $$;`;
    const history = (key: string) => [
      `CREATE TABLE IF NOT EXISTS "parents" (id serial PRIMARY KEY, project_id uuid NOT NULL, UNIQUE (project_id, id));
       CREATE TABLE IF NOT EXISTS "children" (id serial PRIMARY KEY, project_id uuid NOT NULL, parent_id int NOT NULL);
       --> statement-breakpoint
       ${wrapped(key)}
       ${scopePolicySql(scope)}`,
    ];
    const run = (migrations: string[]) =>
      migrationScopeViolations(
        scope,
        migrations.map((sql, index) => ({ name: `000${index}_m.sql`, sql })),
      ).violations;
    const wrong = history('FOREIGN KEY ("parent_id") REFERENCES "public"."parents"("id")');
    expect(run(wrong)).toEqual([
      expect.stringContaining('children_parent_fk children → parents without a pair of project_id columns'),
    ]);
    expect(run([...wrong, 'ALTER TABLE children DROP CONSTRAINT children_parent_fk;'])).toEqual([]);
    expect(
      run(history('FOREIGN KEY ("project_id","parent_id") REFERENCES "public"."parents"("project_id","id")')),
    ).toEqual([]);
  });

  it('the scope column is renamed or dropped — the table is no longer protected by this scope: a violation for a listed table', () => {
    expect(check(['ALTER TABLE items RENAME COLUMN project_id TO owner_id;'])).toEqual([
      'items is in the scope list, but it has no column project_id',
    ]);
    expect(check(['ALTER TABLE items DROP COLUMN project_id;'])).toEqual([
      'items is in the scope list, but it has no column project_id',
    ]);
    expect(check(['ALTER TABLE items DROP COLUMN body;'])).toEqual([]);
    const plain = 'CREATE TABLE plain (id int, owner_id uuid);';
    expect(check([plain, 'ALTER TABLE plain RENAME COLUMN owner_id TO project_id;'])).toEqual([
      '0002_m.sql: plain gets the column project_id, but the migration does not enable ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, policy scope_app_project_id',
      'plain: the column project_id exists, but the table is not in the scope list; add it, or, for a table that is read before the scope is known (memberships of a user), name the column otherwise',
    ]);
  });

  it('a child of a scope table from an ancestor without the scope column is a violation; an ancestor with the column or NO INHERIT is clean', () => {
    const scope = scopeOf(['documents']);
    const protect = scopePolicySql(scope);
    const run = (migrations: string[]) =>
      migrationScopeViolations(
        scope,
        migrations.map((sql, index) => ({ name: `000${index}_m.sql`, sql })),
      ).violations;
    const ancestor = 'CREATE TABLE entity (id serial, title text);';
    const child = `CREATE TABLE documents (project_id uuid NOT NULL, body text) INHERITS (entity);\n${protect}`;
    const message =
      '0001_m.sql: documents inherits entity without the column project_id — a query to entity reads and changes the rows of documents of all scopes, TRUNCATE erases them';
    expect(run([ancestor, child])).toEqual([message]);
    expect(run([ancestor, child, 'ALTER TABLE documents NO INHERIT entity;'])).toEqual([]);
    expect(
      run([
        ancestor,
        `CREATE TABLE documents (project_id uuid NOT NULL, body text);\n${protect}`,
        'ALTER TABLE documents INHERIT entity;',
      ]),
    ).toEqual([
      '0002_m.sql: documents inherits entity without the column project_id — a query to entity reads and changes the rows of documents of all scopes, TRUNCATE erases them',
    ]);
    // A twin: the ancestor is the scope table itself.
    const both = scopeOf(['documents', 'archive']);
    expect(
      migrationScopeViolations(both, [
        {
          name: '0000_m.sql',
          sql: `CREATE TABLE documents (project_id uuid NOT NULL);\nCREATE TABLE archive (note text) INHERITS (documents);\n${scopePolicySql(both)}`,
        },
      ]).violations,
    ).toEqual([]);
  });

  it('membership in the cross-scope access role through CREATE ROLE … IN ROLE / ROLE and ALTER GROUP, REPLICATION is a violation; the twins are clean', () => {
    for (const sql of [
      'CREATE ROLE helper IN ROLE app_maintenance;',
      'CREATE USER helper LOGIN IN GROUP reports, app_maintenance;',
      'CREATE ROLE app_maintenance ROLE app;',
      'CREATE ROLE app_maintenance NOLOGIN ADMIN app;',
      'ALTER GROUP app_maintenance ADD USER app;',
      'CREATE ROLE pg_like IN ROLE pg_execute_server_program;',
      'ALTER ROLE app REPLICATION;',
      'CREATE ROLE replicator LOGIN REPLICATION;',
    ]) {
      expect([sql, check([sql])]).toEqual([sql, [expect.any(String)]]);
    }
    for (const sql of [
      "CREATE ROLE app_maintenance LOGIN PASSWORD 'x' NOSUPERUSER NOBYPASSRLS NOREPLICATION;",
      'CREATE ROLE helper IN ROLE reports;',
      'ALTER GROUP reports ADD USER app;',
      'ALTER ROLE app NOREPLICATION;',
      'CREATE ROLE reports ROLE app;',
    ]) {
      expect([sql, check([sql])]).toEqual([sql, []]);
    }
  });

  it('the transition of the cross-scope access policy as drizzle-kit writes it (ALTER POLICY … TO … USING … WITH CHECK) is clean; ALTER into a foreign form is a violation', () => {
    const maintenance = `NULLIF(current_setting('app.project_id', true), '') IS NULL`;
    const oldForm =
      'DROP POLICY scope_app_project_id_maintenance ON items; CREATE POLICY "scope_app_project_id_maintenance" ON "items" AS PERMISSIVE FOR ALL TO "app_maintenance" USING (true) WITH CHECK (true);';
    expect(
      check([
        oldForm,
        `ALTER POLICY "scope_app_project_id_maintenance" ON "items" TO "app_maintenance" USING (${maintenance}) WITH CHECK (${maintenance});`,
      ]),
    ).toEqual([]);
    expect(
      check([
        `ALTER POLICY "scope_app_project_id_maintenance" ON "items" TO public USING (${maintenance}) WITH CHECK (${maintenance});`,
      ]),
    ).toEqual([
      '0001_m.sql: the policy scope_app_project_id_maintenance on items is not the one the package builds — the cross-scope access role sees all rows only without a scope context',
    ]);
    expect(
      check([
        'CREATE POLICY reports ON items USING (true);',
        'ALTER POLICY reports ON items RENAME TO reports_all;',
      ]),
    ).toEqual([
      '0002_m.sql: the permissive policy reports_all on items — it is combined with the scope policy through OR and widens access',
    ]);
    expect(check([`ALTER POLICY scope_app_project_id ON items USING (${PREDICATE});`])).toEqual([]);
  });

  it('a foreign key without a list of parent columns — by the parent primary key', () => {
    const scope = scopeOf(['parents', 'children']);
    const run = (parentKey: string) =>
      migrationScopeViolations(scope, [
        {
          name: '0000_m.sql',
          sql:
            `CREATE TABLE parents (id int, project_id uuid NOT NULL, ${parentKey});\n` +
            'CREATE TABLE children (id int, project_id uuid NOT NULL, parent_id int,\n' +
            '  FOREIGN KEY (project_id, parent_id) REFERENCES parents);\n' +
            scopePolicySql(scope),
        },
      ]).violations;
    expect(run('PRIMARY KEY (project_id, id)')).toEqual([]);
    expect(run('PRIMARY KEY (id)')).toHaveLength(1);
  });

  it('ALTER VIEW SET/RESET security_invoker, a rule on a table and on a scope view, a short notScoped reason — exact answers', () => {
    const view = 'CREATE VIEW items_v WITH (security_invoker) AS SELECT * FROM items;';
    const invokerOff =
      '0001_m.sql: the view items_v over scope data without security_invoker = true — the policies are applied to its owner';
    expect(check([view, 'ALTER VIEW items_v RESET (security_invoker);'])).toEqual([invokerOff]);
    expect(check([view, 'ALTER VIEW items_v SET (security_invoker = false);'])).toEqual([invokerOff]);
    expect(check([view, 'ALTER VIEW items_v SET (security_barrier = true);'])).toEqual([]);
    expect(check(['CREATE RULE keep AS ON DELETE TO items DO INSTEAD NOTHING;'])).toEqual([
      '0001_m.sql: the rule keep on items concerns scope data — it runs with the rights of the table owner; replace it with a trigger',
    ]);
    expect(check([view, 'CREATE RULE v_ins AS ON INSERT TO items_v DO INSTEAD NOTHING;'])).toEqual([
      '0002_m.sql: the rule v_ins on items_v concerns scope data — it runs with the rights of the table owner; replace it with a trigger',
    ]);
    expect(
      check([
        'CREATE TABLE sink (id int); CREATE TABLE log (id int);',
        'CREATE RULE copy AS ON INSERT TO sink DO ALSO INSERT INTO log VALUES (1);',
      ]),
    ).toEqual([]);
    expect(check(['SELECT * INTO copy FROM items;'], { notScoped: { copy: 'short one' } })).toEqual([
      'allowance copy: the reason is shorter than 20 characters — explain why',
      silent('0001_m.sql', 'SELECT'),
    ]);
  });
});
