import { drizzle } from 'drizzle-orm/node-postgres';

import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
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
import { assertScopeReady } from './assert-scope-ready';

/** Each test shows the effect on the rows of scope B, and the check refuses the start; its twin is ready. */
describeDb(
  'assertScopeReady: the work of scope A reaches scope B through rights of others [PG_TEST_URL required]',
  () => {
    let database: ScopeTestDatabase;
    const scopeOf = (tables: string[] = ['items', 'notes']): ProjectScope =>
      defineProjectScope({
        setting: 'app.project_id',
        column: 'project_id',
        columnType: SCOPE_COLUMN_TYPE.uuid,
        tables,
        maintenanceRole: database.roles.maintenance,
      });
    const inA = async (scope: ProjectScope, sql: string): Promise<void> => {
      await withScope(database.appDb, scope, PROJECT.a, (_tx, client) => client.query(sql));
    };
    const definer: [string, null][] = [[SCOPE_PROBLEM.securityDefiner, null]];
    const across: [string, string][] = [[SCOPE_PROBLEM.foreignKeyAcrossScopes, 'docs']];
    const routine = (name: string, body: string, language = 'plpgsql', args = '', returns = 'void'): string =>
      `CREATE FUNCTION public.${name}(${args}) RETURNS ${returns} LANGUAGE ${language} SECURITY DEFINER AS $fn$${body}$fn$;
     ALTER FUNCTION public.${name} OWNER TO ${database.roles.reader};`;

    beforeAll(async () => {
      database = await createScopeTestDatabase();
    });
    afterEach(async () => {
      await database.admin.query(`
      DROP TABLE IF EXISTS public.children, public.parents, public.docs, public.archive, public.plans CASCADE;
      DROP VIEW IF EXISTS public.plans_v CASCADE;
      DROP MATERIALIZED VIEW IF EXISTS public.items_mv CASCADE;
      DROP FUNCTION IF EXISTS public.attack CASCADE;
      DROP FUNCTION IF EXISTS public.forget CASCADE;
      DROP OWNED BY ${database.roles.app};
      REVOKE EXECUTE ON FUNCTION pg_read_file(text) FROM ${database.roles.reader};
    `);
    });
    afterAll(async () => {
      await database?.drop();
    });

    describe('a cascade from a shared table the role may change only indirectly', () => {
      const docs = async (scope: ProjectScope, plans: string, parent = 'plans'): Promise<void> => {
        await database.admin.query(
          `${plans} INSERT INTO plans VALUES (10); GRANT SELECT, REFERENCES ON ${parent} TO ${database.roles.app}`,
        );
        await database.app.query(`
        CREATE TABLE docs (project_id uuid NOT NULL, body text, plan_id int REFERENCES ${parent} (id) ON DELETE CASCADE);
        ${scopePolicySql(scope)}`);
        await database.admin.query(
          `INSERT INTO docs VALUES ('${PROJECT.a}', 'doc A', 10), ('${PROJECT.b}', 'doc B', 10)`,
        );
      };

      it('through a SECURITY DEFINER function whose owner has DELETE on it', async () => {
        const scope = scopeOf(['docs']);
        await docs(scope, 'CREATE TABLE plans (id int PRIMARY KEY);');
        await database.admin.query(routine('attack', 'BEGIN DELETE FROM public.plans WHERE id = 10; END'));
        // The twin: the owner of the function may not delete.
        expect(await problemsOf(database.app, scope)).toBe('ready');
        await database.admin.query(`GRANT SELECT, DELETE ON plans TO ${database.roles.reader}`);
        const answer = await problemsOf(database.app, scope);
        await inA(scope, 'SELECT public.attack()');
        expect(await bodiesOf(database.admin, 'docs')).toEqual([]);
        expect(answer).not.toBe('ready');
      });

      it('through an updatable view of another owner', async () => {
        const scope = scopeOf(['docs']);
        await docs(scope, 'CREATE TABLE plans (id int PRIMARY KEY);');
        await database.admin.query('CREATE VIEW public.plans_v AS SELECT id FROM public.plans');
        expect(await problemsOf(database.app, scope)).toBe('ready');
        await database.admin.query(`GRANT SELECT, DELETE ON plans_v TO ${database.roles.app}`);
        const answer = await problemsOf(database.app, scope);
        await inA(scope, 'DELETE FROM public.plans_v WHERE id = 10');
        expect(await bodiesOf(database.admin, 'docs')).toEqual([]);
        expect(answer).toEqual(across);
      });

      it('through a rule on another table', async () => {
        const scope = scopeOf(['docs']);
        await docs(scope, 'CREATE TABLE plans (id int PRIMARY KEY);');
        await database.admin.query(`CREATE TABLE public.archive (id int);
          CREATE RULE wipe AS ON INSERT TO archive DO ALSO DELETE FROM plans WHERE id = NEW.id`);
        expect(await problemsOf(database.app, scope)).toBe('ready');
        await database.admin.query(`GRANT INSERT ON archive TO ${database.roles.app}`);
        const answer = await problemsOf(database.app, scope);
        await inA(scope, 'INSERT INTO public.archive VALUES (10)');
        expect(await bodiesOf(database.admin, 'docs')).toEqual([]);
        expect(answer).toEqual(across);
      });

      it('through the partitioned root, when the key references the partition', async () => {
        const scope = scopeOf(['docs']);
        await docs(
          scope,
          `CREATE TABLE plans (id int PRIMARY KEY) PARTITION BY RANGE (id);
         CREATE TABLE plans_low PARTITION OF plans FOR VALUES FROM (0) TO (100);`,
          'plans_low',
        );
        expect(await problemsOf(database.app, scope)).toBe('ready');
        await database.admin.query(`GRANT SELECT, DELETE ON plans TO ${database.roles.app}`);
        const answer = await problemsOf(database.app, scope);
        await inA(scope, 'DELETE FROM public.plans WHERE id = 10');
        expect(await bodiesOf(database.admin, 'docs')).toEqual([]);
        expect(answer).toEqual(across);
      });
    });

    describe('a SECURITY DEFINER function whose owner has a right the session itself is refused for', () => {
      it('TRUNCATE on a scope table', async () => {
        const scope = scopeOf();
        await createScopeTables(database, scope);
        await database.admin.query(routine('attack', 'BEGIN TRUNCATE public.items; END'));
        expect(await problemsOf(database.app, scope)).toBe('ready');
        await database.app.query(`GRANT TRUNCATE ON items TO ${database.roles.reader}`);
        const answer = await problemsOf(database.app, scope);
        await inA(scope, 'SELECT public.attack()');
        expect(await bodiesOf(database.admin, 'items')).toEqual([]);
        expect(answer).toEqual(definer);
      });

      it('DELETE without SELECT on a table with the scope column outside the list', async () => {
        const scope = scopeOf();
        await createScopeTables(database, scope);
        await database.admin.query(`
        CREATE TABLE public.archive (project_id uuid, body text);
        INSERT INTO archive VALUES ('${PROJECT.b}', 'archived B');
        ${routine('attack', 'BEGIN DELETE FROM public.archive; END')}`);
        expect(await problemsOf(database.app, scope)).toBe('ready');
        await database.admin.query(`GRANT DELETE ON archive TO ${database.roles.reader}`);
        const answer = await problemsOf(database.app, scope);
        await inA(scope, 'SELECT public.attack()');
        expect(await bodiesOf(database.admin, 'archive')).toEqual([]);
        expect(answer).toEqual(definer);
      });

      it('the server files', async () => {
        const scope = scopeOf();
        await createScopeTables(database, scope);
        await database.admin.query(`
        GRANT EXECUTE ON FUNCTION pg_read_file(text) TO ${database.roles.reader};
        ${routine('attack', 'SELECT pg_read_file($1)', 'sql', 'path text', 'text')}`);
        await inA(scope, "SELECT public.attack('PG_VERSION')");
        expect(await problemsOf(database.app, scope)).toEqual(definer);
      });
    });

    describe('a trigger the session fires without a change of the table of the trigger', () => {
      const wipe = `CREATE FUNCTION public.attack() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS
      $fn$BEGIN DELETE FROM public.notes; RETURN COALESCE(OLD, NEW); END$fn$;
      REVOKE EXECUTE ON FUNCTION public.attack FROM PUBLIC;`;
      const start = async (sql: string): Promise<ProjectScope> => {
        const scope = scopeOf();
        await createScopeTables(database, scope);
        await database.admin.query(`${wipe} ${sql}`);
        return scope;
      };

      it('through an updatable view and through a foreign key action', async () => {
        const scope = await start(`
        CREATE TABLE public.plans (id int PRIMARY KEY);
        CREATE TABLE public.archive (plan_id int REFERENCES public.plans ON DELETE CASCADE);
        CREATE VIEW public.plans_v AS SELECT plan_id FROM public.archive;
        CREATE TRIGGER attack AFTER INSERT OR DELETE ON public.archive FOR EACH ROW EXECUTE FUNCTION public.attack();
        INSERT INTO plans VALUES (1), (2);
        GRANT SELECT ON plans, archive, plans_v TO ${database.roles.app}`);
        expect(await problemsOf(database.app, scope)).toBe('ready');
        for (const [grant, change] of [
          ['GRANT INSERT ON plans_v', 'INSERT INTO public.plans_v VALUES (1)'],
          ['GRANT DELETE ON plans', 'DELETE FROM public.plans WHERE id = 1'],
        ] as const) {
          await database.admin.query(
            `TRUNCATE notes; INSERT INTO notes (project_id, body) VALUES ('${PROJECT.b}', 'b.note');
           REVOKE INSERT ON plans_v FROM ${database.roles.app}; ${grant} TO ${database.roles.app}`,
          );
          const answer = await problemsOf(database.app, scope);
          await inA(scope, change);
          expect(await bodiesOf(database.admin, 'notes')).toEqual([]);
          expect(answer).toEqual(definer);
        }
      });

      it('a statement trigger of a partition is not fired by a change of the parent, a row trigger is', async () => {
        const scope = await start(`
        CREATE TABLE public.plans (id int) PARTITION BY RANGE (id);
        CREATE TABLE plans_low PARTITION OF plans FOR VALUES FROM (0) TO (100);
        CREATE TRIGGER attack AFTER INSERT ON public.plans_low FOR EACH STATEMENT EXECUTE FUNCTION public.attack();
        GRANT INSERT ON plans TO ${database.roles.app}`);
        const before = await bodiesOf(database.admin, 'notes');
        expect(before).toContain('b.note');
        await inA(scope, 'INSERT INTO public.plans VALUES (1)');
        expect(await bodiesOf(database.admin, 'notes')).toEqual(before);
        expect(await problemsOf(database.app, scope)).toBe('ready');
        await database.admin.query(`DROP TRIGGER attack ON plans_low;
        CREATE TRIGGER attack AFTER INSERT ON public.plans_low FOR EACH ROW EXECUTE FUNCTION public.attack()`);
        const answer = await problemsOf(database.app, scope);
        await inA(scope, 'INSERT INTO public.plans VALUES (1)');
        expect(await bodiesOf(database.admin, 'notes')).toEqual([]);
        expect(answer).toEqual(definer);
      });
    });

    it('a definer of another owner behind a view that the body of a definer reads', async () => {
      const scope = scopeOf();
      await createScopeTables(database, scope);
      await database.admin.query(`
      CREATE FUNCTION public.forget() RETURNS SETOF text LANGUAGE sql SECURITY DEFINER AS 'SELECT body FROM public.items';
      REVOKE EXECUTE ON FUNCTION public.forget FROM PUBLIC;
      CREATE VIEW public.plans_v AS SELECT b AS body FROM public.forget() AS b;
      GRANT SELECT ON public.plans_v TO ${database.roles.reader}, ${database.roles.app};
      ${routine('attack', 'SELECT body FROM public.plans_v', 'sql', '', 'SETOF text')}`);
      // The server checks EXECUTE on a function in a view for whoever reads it.
      await expect(inA(scope, 'SELECT * FROM public.plans_v')).rejects.toThrow();
      await expect(inA(scope, 'SELECT public.attack()')).rejects.toThrow();
      expect(await problemsOf(database.app, scope)).toBe('ready');
      await database.admin.query(`GRANT EXECUTE ON FUNCTION public.forget TO ${database.roles.reader}`);
      const seen = await withScope(database.appDb, scope, PROJECT.a, async (_tx, client) =>
        (await client.query<{ body: string }>('SELECT public.attack() AS body')).rows.map((row) => row.body),
      );
      expect(seen).toContain('b.1');
      expect(await problemsOf(database.app, scope)).toEqual(definer);
      await expect(assertScopeReady(database.app, scope)).rejects.toThrow(
        /make a role without such access the owner of it or of forget\(\).*, or revoke EXECUTE/,
      );
    });

    it('a relation without protection behind a view with the rights of the caller', async () => {
      const scope = scopeOf();
      await createScopeTables(database, scope);
      await database.admin.query(`
      CREATE MATERIALIZED VIEW public.items_mv AS SELECT body FROM public.items;
      CREATE VIEW public.plans_v WITH (security_invoker = true) AS SELECT body FROM public.items_mv;
      GRANT SELECT ON public.plans_v TO ${database.roles.reader};
      ${routine('attack', 'SELECT body FROM public.plans_v', 'sql', '', 'SETOF text')}`);
      expect(await problemsOf(database.app, scope)).toBe('ready');
      await database.admin.query(`GRANT SELECT ON public.items_mv TO ${database.roles.reader}`);
      expect(await problemsOf(database.app, scope)).toEqual(definer);
    });

    it('names are compared as whole words, C functions of extensions lead nowhere; an INSERT-only audit owner is fine', async () => {
      const scope = scopeOf();
      await createScopeTables(database, scope);
      await database.admin.query(`
      CREATE EXTENSION IF NOT EXISTS citext;
      CREATE MATERIALIZED VIEW public.items_mv AS SELECT body FROM public.items;
      GRANT SELECT ON public.items_mv TO ${database.roles.reader};
      CREATE TABLE public.archive (project_id uuid, body text);
      GRANT INSERT ON public.archive TO ${database.roles.reader};
      ${routine('attack', "BEGIN INSERT INTO public.archive VALUES (NULL, 'maximum of items_mv_old'); END")}`);
      try {
        expect(await problemsOf(database.app, scope)).toBe('ready');
        await database.admin.query(
          `CREATE OR REPLACE FUNCTION public.attack() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $fn$BEGIN PERFORM body FROM public.items_mv; END$fn$`,
        );
        expect(await problemsOf(database.app, scope)).toEqual(definer);
      } finally {
        await database.admin.query('DROP EXTENSION IF EXISTS citext');
      }
    });

    it('a permissive policy of the owner matters only to a body that names the table', async () => {
      const scope = scopeOf();
      await createScopeTables(database, scope);
      await database.admin.query(`
      CREATE POLICY own ON public.items FOR SELECT TO ${database.roles.reader} USING (true);
      GRANT SELECT ON public.items TO ${database.roles.reader};
      ${routine('attack', 'SELECT 1', 'sql', '', 'int')}`);
      expect(await problemsOf(database.app, scope)).toBe('ready');
      await database.admin.query(
        `CREATE FUNCTION public.attack(text) RETURNS SETOF text LANGUAGE sql SECURITY DEFINER AS 'SELECT body FROM public.items';
       ALTER FUNCTION public.attack(text) OWNER TO ${database.roles.reader};`,
      );
      expect(await problemsOf(database.app, scope)).toEqual(definer);
      await database.admin.query('DROP FUNCTION public.attack(text)');
    });

    it('a right on one column does not start ON UPDATE CASCADE of another', async () => {
      const scope = scopeOf(['docs']);
      await database.admin.query(`CREATE TABLE public.plans (id int PRIMARY KEY, title text);
      GRANT SELECT, REFERENCES, UPDATE (title) ON public.plans TO ${database.roles.app};`);
      await database.app.query(`CREATE TABLE docs (project_id uuid NOT NULL, body text,
      plan_id int REFERENCES plans (id) ON DELETE RESTRICT ON UPDATE CASCADE); ${scopePolicySql(scope)}`);
      expect(await problemsOf(database.app, scope)).toBe('ready');
      await database.admin.query(`GRANT UPDATE (id) ON public.plans TO ${database.roles.app}`);
      expect(await problemsOf(database.app, scope)).toEqual(across);
    });

    it('hundreds of functions with dynamic SQL and thousands of roles: an answer, and no query outlives the ceiling', async () => {
      const scope = scopeOf();
      await createScopeTables(database, scope);
      const prefix = `${database.roles.app}_many`;
      await database.admin.query(`CREATE SCHEMA many; GRANT USAGE ON SCHEMA many TO PUBLIC;
      DO $do$ BEGIN
        FOR i IN 1..600 LOOP
          EXECUTE format('CREATE FUNCTION many.f%s() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS %L', i, 'BEGIN EXECUTE ''SELECT 1''; END');
          EXECUTE format('ALTER FUNCTION many.f%s() OWNER TO ${database.roles.reader}', i);
        END LOOP;
        FOR i IN 1..2000 LOOP EXECUTE format('CREATE ROLE %I', '${prefix}' || i); END LOOP;
      END $do$`);
      try {
        expect(await problemsOf(database.app, scope)).toBe('ready');
        await expect(assertScopeReady(database.app, scope, { timeoutMs: 15 })).rejects.toThrow(
          'did not fit into 15 ms',
        );
        await new Promise((resolve) => setTimeout(resolve, 200));
        const { rows } = await database.admin.query(
          "SELECT query FROM pg_stat_activity WHERE usename = $1 AND state = 'active'",
          [database.roles.app],
        );
        expect(rows).toEqual([]);
      } finally {
        await database.admin.query(`DROP SCHEMA many CASCADE;
        DO $do$ BEGIN FOR i IN 1..2000 LOOP EXECUTE format('DROP ROLE %I', '${prefix}' || i); END LOOP; END $do$`);
      }
    }, 60_000);

    it('a query passed as text to query_to_xml is dynamic SQL without the word EXECUTE', async () => {
      const scope = scopeOf();
      await createScopeTables(database, scope);
      await database.admin.query(`
      CREATE MATERIALIZED VIEW public.items_mv AS SELECT body FROM public.items;
      GRANT SELECT ON public.items_mv TO ${database.roles.reader};
      ${routine('attack', "SELECT query_to_xml($1, true, false, '')::text", 'sql', 'query text', 'text')}`);
      const seen = await withScope(
        database.appDb,
        scope,
        PROJECT.a,
        async (_tx, client) =>
          (await client.query<{ xml: string }>("SELECT public.attack('SELECT body FROM items_mv') AS xml"))
            .rows[0]?.xml,
      );
      expect(seen).toContain('b.1');
      expect(await problemsOf(database.app, scope)).toEqual(definer);
    });

    it('a member of pg_read_all_data reads the statistics of every scope from pg_statistic', async () => {
      const scope = scopeOf();
      await createScopeTables(database, scope);
      const login = await database.extraRole('alldata');
      await database.admin.query(`ANALYZE items; GRANT pg_read_all_data TO ${login.role}`);
      const read = async (from: string): Promise<string> =>
        JSON.stringify((await login.pool.query(from)).rows);
      // The view hides it, the catalog under the same membership does not.
      expect(
        await read("SELECT histogram_bounds::text FROM pg_stats WHERE tablename = 'items'"),
      ).not.toContain('b.1');
      expect(
        await read(
          "SELECT stavalues1::text, stavalues2::text FROM pg_statistic WHERE starelid = 'items'::regclass",
        ),
      ).toContain('b.1');
      expect(await problemsOf(login.pool, scope)).not.toBe('ready');
    });

    it.each([
      ['ON DELETE SET NULL (parent_id)', 'DELETE FROM parents'],
      ['ON DELETE SET DEFAULT (parent_id)', 'DELETE FROM parents'],
      ['ON UPDATE CASCADE', 'UPDATE parents SET id = 7'],
    ])('a BEFORE UPDATE trigger under %s runs without FORCE too', async (action, change) => {
      const scope = scopeOf(['items', 'notes', 'parents', 'children']);
      await createScopeTables(database, scope, scopePolicySql(scopeOf()));
      await database.app.query(`
      CREATE TABLE parents (id int, project_id uuid NOT NULL, UNIQUE (project_id, id));
      CREATE TABLE children (id int, project_id uuid NOT NULL, parent_id int,
        FOREIGN KEY (project_id, parent_id) REFERENCES parents (project_id, id) ${action});
      ${scopePolicySql(scope, { tables: ['parents', 'children'] })}
      CREATE FUNCTION forget() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN DELETE FROM notes; RETURN NEW; END$$;
      CREATE TRIGGER forget BEFORE UPDATE ON children FOR EACH ROW EXECUTE FUNCTION forget();`);
      await database.admin.query(`
        INSERT INTO parents VALUES (1, '${PROJECT.a}'); INSERT INTO children VALUES (1, '${PROJECT.a}', 1);
        DELETE FROM notes; INSERT INTO notes (project_id, body) VALUES ('${PROJECT.b}', 'b.note')`);
      expect(await problemsOf(database.app, scope)).toEqual([[SCOPE_PROBLEM.triggerInCascade, null]]);
      await withScope(drizzle({ client: database.pool('app', 1) }), scope, PROJECT.a, (_tx, client) =>
        client.query(change),
      );
      expect(await bodiesOf(database.admin, 'notes')).toEqual([]);
      // The twin: a trigger on a column that the key does not change.
      await database.app.query(`DROP TRIGGER forget ON children;
        CREATE TRIGGER forget BEFORE UPDATE OF id ON children FOR EACH ROW EXECUTE FUNCTION forget();`);
      expect(await problemsOf(database.app, scope)).toBe('ready');
      // A generated column changes together with what it is computed from.
      await database.app.query(`DROP TRIGGER forget ON children;
        ALTER TABLE children ADD COLUMN twice int GENERATED ALWAYS AS (parent_id * 2) STORED;
        CREATE TRIGGER forget BEFORE UPDATE OF twice ON children FOR EACH ROW EXECUTE FUNCTION forget();`);
      expect(await problemsOf(database.app, scope)).toEqual([[SCOPE_PROBLEM.triggerInCascade, null]]);
    });

    it('a BEFORE trigger inside a cascade runs as the table owner without FORCE, and its plan stays on the connection', async () => {
      const scope = scopeOf(['items', 'notes', 'parents', 'children']);
      await createScopeTables(database, scope, scopePolicySql(scopeOf()));
      const trigger = (when: string): string => `
      DROP TRIGGER IF EXISTS forget ON children;
      CREATE TRIGGER forget ${when} DELETE ON children FOR EACH ROW EXECUTE FUNCTION forget();`;
      await database.app.query(`
      CREATE TABLE parents (id int, project_id uuid NOT NULL, UNIQUE (project_id, id));
      CREATE TABLE children (id int, project_id uuid NOT NULL, parent_id int,
        FOREIGN KEY (project_id, parent_id) REFERENCES parents (project_id, id) ON DELETE CASCADE);
      ${scopePolicySql(scope, { tables: ['parents', 'children'] })}
      CREATE FUNCTION forget() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN DELETE FROM notes; RETURN OLD; END$$;
      ${trigger('BEFORE')}`);
      const fill = async (): Promise<void> => {
        await database.admin.query(`
        DELETE FROM children; DELETE FROM parents; DELETE FROM notes;
        INSERT INTO parents VALUES (1, '${PROJECT.a}');
        INSERT INTO children VALUES (1, '${PROJECT.a}', 1), (2, '${PROJECT.b}', NULL);
        INSERT INTO notes (project_id, body) VALUES ('${PROJECT.a}', 'a.note'), ('${PROJECT.b}', 'b.note')`);
      };
      const cascade = async (pool: ReturnType<ScopeTestDatabase['pool']>): Promise<string[]> => {
        await withScope(drizzle({ client: pool }), scope, PROJECT.a, (_tx, client) =>
          client.query('DELETE FROM parents'),
        );
        return bodiesOf(database.admin, 'notes');
      };
      await fill();
      expect(await cascade(database.pool('app', 1))).toEqual([]);
      expect(await problemsOf(database.app, scope)).toEqual([[SCOPE_PROBLEM.triggerInCascade, null]]);
      // The twin: AFTER, the policies apply and the start is allowed.
      await database.app.query(trigger('AFTER'));
      await fill();
      expect(await cascade(database.pool('app', 1))).toEqual(['b.note']);
      expect(await problemsOf(database.app, scope)).toBe('ready');
    });
  },
);
