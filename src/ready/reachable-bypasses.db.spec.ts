import { drizzle } from 'drizzle-orm/node-postgres';

import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import { withCrossScope } from '../context/with-cross-scope';
import { withScope } from '../context/with-scope';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import { bodiesOf } from '../testing/bodies-of';
import { createScopeTables } from '../testing/create-scope-tables';
import { describeDb } from '../testing/describe-db';
import { problemsOf } from '../testing/problems-of';
import { PROJECT } from '../testing/project.constant';
import { createScopeTestDatabase } from '../testing/scope-test-database';
import type { ScopeTestDatabase } from '../testing/scope-test-database.type';
import type { ProjectScope } from '../types/project-scope.type';

/**
 * Bypasses reached in more than one step: a cascade through a table in between, a definer routine whose owner is
 * let in by its own policy or calls another definer, a role reached through another role. Each test first shows the
 * bypass on the server, then the refusal, and next to it a legitimate twin that stays ready.
 */
describeDb('assertScopeReady: bypasses reached in several steps [PG_TEST_URL required]', () => {
  let database: ScopeTestDatabase;
  let version = 0;

  const scopeOf = (tables: string[] = ['items', 'notes'], maintenanceRole?: string): ProjectScope =>
    defineProjectScope({
      setting: 'app.project_id',
      column: 'project_id',
      columnType: SCOPE_COLUMN_TYPE.uuid,
      tables,
      maintenanceRole: maintenanceRole ?? database.roles.maintenance,
    });
  const inA = async (scope: ProjectScope, sql: string): Promise<string[]> =>
    withScope(database.appDb, scope, PROJECT.a, async (_tx, client) =>
      (await client.query<{ body: string }>(sql)).rows.map((row) => row.body).sort(),
    );
  const acrossKey = (table: string): [string, string][] => [[SCOPE_PROBLEM.foreignKeyAcrossScopes, table]];
  const definer: [string, null][] = [[SCOPE_PROBLEM.securityDefiner, null]];
  const everyBody = ['a.1', 'a.2', 'b.1'];

  beforeAll(async () => {
    database = await createScopeTestDatabase();
    const { rows } = await database.admin.query<{ v: string }>(
      "SELECT current_setting('server_version_num') AS v",
    );
    version = Number(rows[0]?.v);
  });
  afterEach(async () => {
    await database.admin.query(`DROP OWNED BY ${database.roles.app}`);
  });
  afterAll(async () => {
    await database?.drop();
  });

  describe('cascades', () => {
    /** `regions → plans → docs`; the application role owns only `docs`. */
    const chain = async (scope: ProjectScope, plansKey: string, docsKey: string): Promise<void> => {
      await database.admin.query(`
        CREATE TABLE regions (id int PRIMARY KEY);
        CREATE TABLE plans (id int PRIMARY KEY, region_id int REFERENCES regions (id) ${plansKey});
        INSERT INTO regions VALUES (1), (2);
        INSERT INTO plans VALUES (10, 1);
        GRANT SELECT ON regions TO ${database.roles.app};
        GRANT SELECT, REFERENCES ON plans TO ${database.roles.app};
      `);
      await database.app.query(`
        CREATE TABLE docs (id serial PRIMARY KEY, project_id uuid NOT NULL, body text NOT NULL,
          plan_id int REFERENCES plans (id) ${docsKey});
        ${scopePolicySql(scope)}
      `);
      await database.admin.query(
        `INSERT INTO docs (project_id, body, plan_id) VALUES ($1, 'doc A', 10), ($2, 'doc B', 10)`,
        [PROJECT.a, PROJECT.b],
      );
    };
    afterEach(async () => {
      await database.admin.query('DROP TABLE IF EXISTS docs, plans, regions CASCADE');
    });

    it('two steps: DELETE only on the far table erases the rows of every scope', async () => {
      const scope = scopeOf(['docs']);
      await chain(scope, 'ON DELETE CASCADE', 'ON DELETE CASCADE');
      // The twin: the chain exists, but the role can change neither table.
      expect(await problemsOf(database.app, scope)).toBe('ready');
      await database.admin.query(`GRANT DELETE ON regions TO ${database.roles.app}`);
      expect(await problemsOf(database.app, scope)).toEqual(acrossKey('docs'));
      await withScope(database.appDb, scope, PROJECT.a, (_tx, client) =>
        client.query('DELETE FROM regions WHERE id = 1'),
      );
      expect(await bodiesOf(database.admin, 'docs')).toEqual([]);
    });

    it('a chain that breaks in the middle (RESTRICT, or an UPDATE of a column nobody references) is ready', async () => {
      const scope = scopeOf(['docs']);
      await chain(scope, 'ON DELETE RESTRICT ON UPDATE CASCADE', 'ON DELETE CASCADE ON UPDATE CASCADE');
      // UPDATE regions.id changes plans.region_id, which docs do not reference.
      await database.admin.query(`GRANT DELETE, UPDATE ON regions TO ${database.roles.app}`);
      expect(await problemsOf(database.app, scope)).toBe('ready');
      await database.admin.query(`GRANT UPDATE ON plans TO ${database.roles.app}`);
      expect(await problemsOf(database.app, scope)).toEqual(acrossKey('docs'));
    });

    it('DELETE on a partition of the shared table is DELETE of its rows', async () => {
      const scope = scopeOf(['docs']);
      await database.admin.query(`
        CREATE TABLE plans (id int PRIMARY KEY) PARTITION BY RANGE (id);
        CREATE TABLE plans_low PARTITION OF plans FOR VALUES FROM (0) TO (100);
        INSERT INTO plans VALUES (10);
        GRANT SELECT, REFERENCES ON plans TO ${database.roles.app};
      `);
      await database.app.query(`
        CREATE TABLE docs (id serial PRIMARY KEY, project_id uuid NOT NULL, body text NOT NULL,
          plan_id int REFERENCES plans (id) ON DELETE CASCADE);
        ${scopePolicySql(scope)}
      `);
      await database.admin.query(
        `INSERT INTO docs (project_id, body, plan_id) VALUES ($1, 'doc A', 10), ($2, 'doc B', 10)`,
        [PROJECT.a, PROJECT.b],
      );
      expect(await problemsOf(database.app, scope)).toBe('ready');
      await database.admin.query(`GRANT SELECT, DELETE ON plans_low TO ${database.roles.app}`);
      expect(await problemsOf(database.app, scope)).toEqual(acrossKey('docs'));
      await withScope(database.appDb, scope, PROJECT.a, (_tx, client) =>
        client.query('DELETE FROM plans_low'),
      );
      expect(await bodiesOf(database.admin, 'docs')).toEqual([]);
    });

    it('a listed partition whose root is not listed: its copy of the key is judged', async () => {
      const scope = scopeOf(['docs_a']);
      await database.admin.query(`
        CREATE TABLE plans (id int PRIMARY KEY);
        GRANT SELECT, REFERENCES, DELETE ON plans TO ${database.roles.app};
      `);
      await database.admin.query(`
        CREATE TABLE docs (project_id uuid NOT NULL, body text, plan_id int REFERENCES plans (id) ON DELETE CASCADE)
          PARTITION BY LIST (project_id);
      `);
      await database.admin.query(
        `CREATE TABLE docs_a PARTITION OF docs FOR VALUES IN ('${PROJECT.a}'); ALTER TABLE docs_a OWNER TO ${database.roles.app}`,
      );
      await database.app.query(scopePolicySql(scope));
      expect(await problemsOf(database.app, scope)).toContainEqual([
        SCOPE_PROBLEM.foreignKeyAcrossScopes,
        'docs_a',
      ]);
    });

    it('a paired key with SET DEFAULT moves the rows to the scope of the default; with a column list it does not', async () => {
      const scope = scopeOf(['parents', 'children']);
      const create = (action: string): Promise<unknown> =>
        database.app.query(`
          CREATE TABLE parents (id int, project_id uuid NOT NULL, UNIQUE (project_id, id));
          CREATE TABLE children (id int, body text, parent_id int, project_id uuid NOT NULL DEFAULT '${PROJECT.b}',
            FOREIGN KEY (project_id, parent_id) REFERENCES parents (project_id, id) ON DELETE ${action});
          ${scopePolicySql(scope)}
        `);
      await create('SET DEFAULT');
      await database.admin.query(
        `INSERT INTO parents VALUES (1, '${PROJECT.a}'); INSERT INTO children VALUES (1, 'child of A', 1, '${PROJECT.a}')`,
      );
      expect(await problemsOf(database.app, scope)).toEqual(acrossKey('children'));
      await withScope(database.appDb, scope, PROJECT.a, (_tx, client) => client.query('DELETE FROM parents'));
      // The bypass is real: the row of A is now a row of B.
      const { rows } = await database.admin.query<{ project_id: string }>('SELECT project_id FROM children');
      expect(rows).toEqual([{ project_id: PROJECT.b }]);
      await database.app.query('DROP TABLE children, parents');
      await create('SET DEFAULT (parent_id)');
      expect(await problemsOf(database.app, scope)).toBe('ready');
    });

    it('a paired key with SET NULL takes the rows out of every scope; with a column list or a NOT NULL column it does not', async () => {
      const scope = scopeOf(['parents', 'children']);
      const create = (action: string, nullability = ''): Promise<unknown> =>
        database.app.query(`
          DROP TABLE IF EXISTS children, parents;
          CREATE TABLE parents (id int, project_id uuid NOT NULL, UNIQUE (project_id, id));
          CREATE TABLE children (id int, body text, parent_id int, project_id uuid ${nullability},
            FOREIGN KEY (project_id, parent_id) REFERENCES parents (project_id, id) ON DELETE ${action});
          ${scopePolicySql(scope)}
        `);
      await create('SET NULL');
      expect(await problemsOf(database.app, scope)).toEqual(acrossKey('children'));
      await create('SET NULL (parent_id)');
      expect(await problemsOf(database.app, scope)).toBe('ready');
      await create('SET NULL', 'NOT NULL');
      expect(await problemsOf(database.app, scope)).toBe('ready');
    });

    it('Postgres 18+: a NOT ENFORCED key neither checks nor cascades — ready', async () => {
      if (version < 180000) {
        expect(version).toBeGreaterThanOrEqual(150000);
        return;
      }
      const scope = scopeOf(['docs']);
      await chain(scope, 'ON DELETE CASCADE', 'ON DELETE CASCADE NOT ENFORCED');
      await database.admin.query(`GRANT DELETE ON regions, plans TO ${database.roles.app}`);
      expect(await problemsOf(database.app, scope)).toBe('ready');
      await withScope(database.appDb, scope, PROJECT.a, (_tx, client) => client.query('DELETE FROM regions'));
      expect(await bodiesOf(database.admin, 'docs')).toEqual(['doc A', 'doc B']);
    });
  });

  describe('SECURITY DEFINER', () => {
    const ownedBy = (name: string, body: string, role: string, language = 'sql'): string => `
      CREATE FUNCTION public.${name}() RETURNS SETOF text LANGUAGE ${language} SECURITY DEFINER AS $fn$${body}$fn$;
      ALTER FUNCTION public.${name}() OWNER TO ${role};`;

    it('the owner is let in by a permissive policy of its own; without that policy — ready', async () => {
      const scope = scopeOf();
      await createScopeTables(database, scope);
      await database.admin.query(
        ownedBy('report_bodies', 'SELECT body FROM public.items', database.roles.reader),
      );
      try {
        // The twin: the same function, the owner is subject to the scope policy.
        expect(await inA(scope, 'SELECT b AS body FROM public.report_bodies() AS b')).toEqual(['a.1', 'a.2']);
        expect(await problemsOf(database.app, scope)).toBe('ready');
        await database.app.query(
          `CREATE POLICY report_all ON items FOR SELECT TO ${database.roles.reader} USING (true)`,
        );
        expect(await inA(scope, 'SELECT b AS body FROM public.report_bodies() AS b')).toEqual(everyBody);
        expect(await problemsOf(database.app, scope)).toEqual(definer);
      } finally {
        await database.admin.query('DROP FUNCTION public.report_bodies()');
      }
    });

    it('it calls a definer of a superuser that only its owner may execute; without that right — ready', async () => {
      const scope = scopeOf();
      await createScopeTables(database, scope);
      await database.admin.query(`
        CREATE FUNCTION public.inner_bodies() RETURNS SETOF text LANGUAGE sql SECURITY DEFINER AS 'SELECT body FROM public.items';
        REVOKE EXECUTE ON FUNCTION public.inner_bodies() FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION public.inner_bodies() TO ${database.roles.reader};
        ${ownedBy('outer_bodies', 'SELECT * FROM public.inner_bodies()', database.roles.reader)}
      `);
      try {
        expect(await inA(scope, 'SELECT b AS body FROM public.outer_bodies() AS b')).toEqual(everyBody);
        expect(await problemsOf(database.app, scope)).toEqual(definer);
        await database.admin.query(
          `REVOKE EXECUTE ON FUNCTION public.inner_bodies() FROM ${database.roles.reader}`,
        );
        expect(await problemsOf(database.app, scope)).toBe('ready');
      } finally {
        await database.admin.query(
          'DROP FUNCTION public.outer_bodies(); DROP FUNCTION public.inner_bodies()',
        );
      }
    });

    it('it reads a materialized view, by name or by dynamic SQL; a body that names something else — ready', async () => {
      const scope = scopeOf();
      await createScopeTables(database, scope);
      await database.admin.query(`
        CREATE MATERIALIZED VIEW public.items_mv AS SELECT body FROM public.items;
        GRANT SELECT ON public.items_mv TO ${database.roles.reader};
      `);
      try {
        const variants: [string, string, 'ready' | [string, null][]][] = [
          ['SELECT body FROM public.items_mv', 'sql', definer],
          [
            "BEGIN RETURN QUERY EXECUTE 'SELECT body FROM public.' || 'items' || '_mv'; END",
            'plpgsql',
            definer,
          ],
          ["SELECT 'nothing'::text", 'sql', 'ready'],
        ];
        for (const [body, language, expected] of variants) {
          await database.admin.query(ownedBy('mv_bodies', body, database.roles.reader, language));
          if (expected !== 'ready') {
            expect(await inA(scope, 'SELECT b AS body FROM public.mv_bodies() AS b')).toEqual(everyBody);
          }
          expect([body, await problemsOf(database.app, scope)]).toEqual([body, expected]);
          await database.admin.query('DROP FUNCTION public.mv_bodies()');
        }
      } finally {
        await database.admin.query(
          'DROP FUNCTION IF EXISTS public.mv_bodies(); DROP MATERIALIZED VIEW public.items_mv',
        );
      }
    });

    it('it writes to a table whose trigger runs a definer of a superuser', async () => {
      const scope = scopeOf();
      await createScopeTables(database, scope);
      await database.admin.query(`
        CREATE TABLE public.jobs (id int);
        CREATE FUNCTION public.wipe() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS
          $fn$BEGIN DELETE FROM public.notes; RETURN NULL; END$fn$;
        REVOKE EXECUTE ON FUNCTION public.wipe() FROM PUBLIC;
        CREATE TRIGGER wipe AFTER INSERT ON public.jobs FOR EACH ROW EXECUTE FUNCTION public.wipe();
        ${ownedBy('enqueue', "INSERT INTO public.jobs VALUES (1) RETURNING 'ok'::text", database.roles.reader)}
      `);
      try {
        // The twin: the owner of the function may not write to jobs, the trigger is out of reach.
        expect(await problemsOf(database.app, scope)).toBe('ready');
        await database.admin.query(`GRANT SELECT, INSERT ON public.jobs TO ${database.roles.reader}`);
        expect(await problemsOf(database.app, scope)).toEqual(definer);
        await inA(scope, 'SELECT b AS body FROM public.enqueue() AS b');
        expect(await bodiesOf(database.admin, 'notes')).toEqual([]);
      } finally {
        await database.admin.query(
          'DROP FUNCTION public.enqueue(); DROP TABLE public.jobs; DROP FUNCTION public.wipe()',
        );
      }
    });
  });

  describe('roles', () => {
    it('Postgres 16+: SET ROLE to a role that INHERITS the maintenance role without SET; without that membership — ready', async () => {
      if (version < 160000) {
        // Below 16 every membership allows SET ROLE: `member-of-maintenance-role` is covered by assert-scope-ready.
        expect(version).toBeGreaterThanOrEqual(150000);
        return;
      }
      const scope = scopeOf();
      await createScopeTables(database, scope);
      const login = await database.extraRole('chainlogin');
      const middle = await database.extraRole('chainmiddle');
      await database.admin.query(`
        GRANT SELECT ON items, notes TO ${login.role};
        GRANT ${middle.role} TO ${login.role} WITH INHERIT FALSE, SET TRUE;
      `);
      expect(await problemsOf(login.pool, scope)).toBe('ready');
      await database.admin.query(
        `GRANT ${database.roles.maintenance} TO ${middle.role} WITH INHERIT TRUE, SET FALSE`,
      );
      try {
        const client = await login.pool.connect();
        try {
          await client.query(`SET ROLE ${middle.role}`);
          const { rows } = await client.query<{ body: string }>('SELECT body FROM items ORDER BY body');
          expect(rows.map((row) => row.body)).toEqual(everyBody);
        } finally {
          client.release(true);
        }
        expect(await problemsOf(login.pool, scope)).toEqual([[SCOPE_PROBLEM.memberOfMaintenanceRole, null]]);
      } finally {
        await database.admin.query(`REVOKE ${database.roles.maintenance} FROM ${middle.role}`);
      }
    });

    it('maintenanceRole is declared and its policy is missing: withCrossScope deletes nothing and succeeds', async () => {
      const scope = scopeOf();
      const without = defineProjectScope({
        setting: 'app.project_id',
        column: 'project_id',
        columnType: SCOPE_COLUMN_TYPE.uuid,
        tables: ['items', 'notes'],
      });
      await createScopeTables(database, scope, scopePolicySql(without));
      const purge = await withCrossScope(
        database.maintenanceDb,
        scope,
        { reason: 'retention: delete everything' },
        async (_tx, client) => (await client.query('DELETE FROM items')).rowCount,
      );
      expect(purge).toBe(0);
      expect(await problemsOf(database.app, scope)).toEqual([
        [SCOPE_PROBLEM.policyMissing, 'items'],
        [SCOPE_PROBLEM.policyMissing, 'notes'],
      ]);
      // The twin: the scope without a maintenance role asks for no such policy.
      expect(await problemsOf(database.app, without)).toBe('ready');
    });

    it('a maintenance role with BYPASSRLS or superuser rights: withScope on its pool reads every scope', async () => {
      for (const [attribute, code] of [
        ['BYPASSRLS', SCOPE_PROBLEM.bypassRls],
        ['SUPERUSER', SCOPE_PROBLEM.superuser],
      ] as const) {
        const strong = await database.extraRole(`maint${attribute.toLowerCase()}`, attribute);
        const scope = scopeOf(['items', 'notes'], strong.role);
        await createScopeTables(database, scope);
        await database.admin.query(`GRANT SELECT ON items, notes TO ${strong.role}`);
        const seen = await withScope(
          drizzle({ client: strong.pool }),
          scope,
          PROJECT.a,
          async (_tx, client) =>
            (await client.query<{ body: string }>('SELECT body FROM items ORDER BY body')).rows.map(
              (row) => row.body,
            ),
        );
        expect(seen).toEqual(everyBody);
        expect(await problemsOf(database.app, scope)).toEqual([[code, null]]);
        await database.admin.query(`DROP OWNED BY ${database.roles.app}`);
      }
    });
  });
});
