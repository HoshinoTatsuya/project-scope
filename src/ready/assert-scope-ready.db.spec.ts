import { Pool } from 'pg';

import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import { withScope } from '../context/with-scope';
import { ScopeNotReadyError } from '../errors/scope-not-ready.error';
import { maintenancePolicySql } from '../policy/maintenance-policy-sql';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import { scopePredicateSql } from '../scope/scope-predicate-sql';
import { bodiesOf } from '../testing/bodies-of';
import { createScopeTables } from '../testing/create-scope-tables';
import { describeDb } from '../testing/describe-db';
import { problemsOf } from '../testing/problems-of';
import { PROJECT } from '../testing/project.constant';
import { createScopeTestDatabase } from '../testing/scope-test-database';
import type { ScopeTestDatabase } from '../testing/scope-test-database.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeColumnType } from '../types/scope-column-type.type';
import { assertScopeReady } from './assert-scope-ready';

describeDb('assertScopeReady: the isolation works for the pool role [PG_TEST_URL required]', () => {
  let database: ScopeTestDatabase;
  let counter = 0;

  beforeAll(async () => {
    database = await createScopeTestDatabase();
  });
  afterAll(async () => {
    await database?.drop();
  });
  // The check judges the WHOLE catalog: a table of the previous test with the scope column would be
  // "outside the list" for the next one. Each test starts from an empty database.
  afterEach(async () => {
    await database.admin.query(`DROP OWNED BY ${database.roles.app}`);
  });

  const scopeOf = (tables: string[], columnType: ScopeColumnType = SCOPE_COLUMN_TYPE.uuid): ProjectScope =>
    defineProjectScope({
      setting: 'app.project_id',
      column: 'project_id',
      columnType,
      tables,
      maintenanceRole: database.roles.maintenance,
    });

  /** A new table of the application role; `protect` is the protection SQL (by default from the package). */
  const table = async (
    protect: (scope: ProjectScope, name: string) => string = (scope) => scopePolicySql(scope),
    column = 'project_id uuid NOT NULL',
    columnType: ScopeColumnType = SCOPE_COLUMN_TYPE.uuid,
  ): Promise<{ name: string; scope: ProjectScope }> => {
    counter += 1;
    const name = `t${counter}`;
    const scope = scopeOf([name], columnType);
    await database.app.query(`CREATE TABLE ${name} (id serial PRIMARY KEY, ${column})`);
    await database.app.query(protect(scope, name));
    // The owner's TRUNCATE privilege is removed also where the protection is written by hand: this suite is about policies.
    await database.app.query(`REVOKE TRUNCATE ON ${name} FROM CURRENT_USER`);
    await database.app.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${name} TO ${database.roles.reader}`);
    return { name, scope };
  };

  it('the protection from the package: ready both for the table owner and for a role with GRANT', async () => {
    const { scope } = await table();
    expect(await problemsOf(database.app, scope)).toEqual('ready');
    expect(await problemsOf(database.reader, scope)).toEqual('ready');
  });

  it('a policy in the drizzle-kit form (TO public) equals the reference', async () => {
    const { scope } = await table(
      (s, name) =>
        `ALTER TABLE "${name}" ENABLE ROW LEVEL SECURITY; ALTER TABLE "${name}" FORCE ROW LEVEL SECURITY; ` +
        `CREATE POLICY "${s.policyName}" ON "${name}" AS PERMISSIVE FOR ALL TO public USING (${scopePredicateSql(s)}) WITH CHECK (${scopePredicateSql(s)}); ` +
        maintenancePolicySql(s, `"${name}"`, s.maintenanceRole as string),
    );
    expect(await problemsOf(database.app, scope)).toEqual('ready');
  });

  it('under a superuser the isolation is not checked: it sees all rows, and the check catches this', async () => {
    const scope = defineProjectScope({
      setting: 'app.project_id',
      column: 'project_id',
      columnType: SCOPE_COLUMN_TYPE.uuid,
      tables: ['items', 'notes'],
    });
    await createScopeTables(database, scope);
    // A suite under a superuser would be green with any policy: without context it sees everything.
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
    expect(await bodiesOf(database.app, 'items')).toEqual([]);
    expect(await problemsOf(database.admin, scope)).toEqual([
      [SCOPE_PROBLEM.bypassRls, null],
      [SCOPE_PROBLEM.superuser, null],
      [SCOPE_PROBLEM.truncatePrivilege, 'items'],
      [SCOPE_PROBLEM.truncatePrivilege, 'notes'],
    ]);
    expect(await problemsOf(database.app, scope)).toEqual('ready');
  });

  it('BYPASSRLS, membership in a role with BYPASSRLS and in the cross-scope access role — a refusal', async () => {
    const { scope } = await table();
    const bypass = await database.extraRole('bypass', 'BYPASSRLS');
    const member = await database.extraRole('member');
    const maintenanceMember = await database.extraRole('maintmember');
    await database.admin.query(`GRANT ${bypass.role} TO ${member.role}`);
    await database.admin.query(`GRANT ${database.roles.maintenance} TO ${maintenanceMember.role}`);
    expect(await problemsOf(bypass.pool, scope)).toEqual([[SCOPE_PROBLEM.bypassRls, null]]);
    expect(await problemsOf(member.pool, scope)).toEqual([[SCOPE_PROBLEM.escalation, null]]);
    // The cross-scope access policy is its own (of the reference form): the reason is the role itself, not "a foreign policy".
    expect(await problemsOf(maintenanceMember.pool, scope)).toEqual([
      [SCOPE_PROBLEM.memberOfMaintenanceRole, null],
    ]);
    expect(await problemsOf(database.maintenance, scope)).toEqual([[SCOPE_PROBLEM.maintenanceRole, null]]);
  });

  it('a scope context outside a transaction (a session SET stayed on the connection) — a refusal', async () => {
    const { scope } = await table();
    const single = database.pool('app', 1);
    await single.query("SET app.project_id = '0a0a0a0a-0000-4000-8000-00000000000a'");
    expect(await problemsOf(single, scope)).toEqual([[SCOPE_PROBLEM.contextOutsideTransaction, null]]);
    // The scope value does not get into the refusal text: it goes to logs.
    await expect(assertScopeReady(single, scope)).rejects.toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('0a0a0a0a') }),
    );
    await single.query('RESET app.project_id');
    expect(await problemsOf(single, scope)).toEqual('ready');
  });

  it('no table; RLS is off and there is no policy', async () => {
    expect(await problemsOf(database.app, scopeOf(['absent']))).toEqual([
      [SCOPE_PROBLEM.tableMissing, 'absent'],
    ]);
    const { name, scope } = await table(() => 'SELECT 1');
    expect(await problemsOf(database.app, scope)).toEqual([
      [SCOPE_PROBLEM.policyMissing, name],
      [SCOPE_PROBLEM.rlsDisabled, name],
    ]);
  });

  it('without FORCE: the owner gets owner-without-force, a role with GRANT gets rls-not-forced', async () => {
    const { name, scope } = await table(
      (s, n) => `${scopePolicySql(s)} ALTER TABLE ${n} NO FORCE ROW LEVEL SECURITY;`,
    );
    expect(await problemsOf(database.app, scope)).toEqual([[SCOPE_PROBLEM.ownerWithoutForce, name]]);
    expect(await problemsOf(database.reader, scope)).toEqual([[SCOPE_PROBLEM.rlsNotForced, name]]);
  });

  it('the wrong policy: passes with an empty context, without WITH CHECK, WITH CHECK (true), not ALL, RESTRICTIVE, not for the role', async () => {
    const both = (s: ProjectScope) => `USING (${scopePredicateSql(s)}) WITH CHECK (${scopePredicateSql(s)})`;
    const variants = [
      (s: ProjectScope) =>
        `USING (current_setting('app.project_id', true) IS NULL OR ${scopePredicateSql(s)}) WITH CHECK (${scopePredicateSql(s)})`,
      (s: ProjectScope) => `USING (${scopePredicateSql(s)})`,
      (s: ProjectScope) => `USING (${scopePredicateSql(s)}) WITH CHECK (true)`,
      // The expressions equal the reference — the difference is only in the command, the kind or the roles.
      (s: ProjectScope) => `FOR UPDATE ${both(s)}`,
      (s: ProjectScope) => `AS RESTRICTIVE ${both(s)}`,
      (s: ProjectScope) => `TO ${database.roles.reader} ${both(s)}`,
    ];
    for (const variant of variants) {
      const { name, scope } = await table(
        (s, n) =>
          `ALTER TABLE ${n} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${n} FORCE ROW LEVEL SECURITY; ` +
          `CREATE POLICY ${s.policyName} ON ${n} ${variant(s)}; ${maintenancePolicySql(s, n, s.maintenanceRole as string)}`,
      );
      expect([variant(scope), await problemsOf(database.app, scope)]).toEqual([
        variant(scope),
        [[SCOPE_PROBLEM.policyMismatch, name]],
      ]);
      await database.app.query(`DROP TABLE ${name}`);
    }
  });

  it('a foreign permissive policy for the role — a refusal; a restrictive one and one for another role — not', async () => {
    const open = await table((s, n) => `${scopePolicySql(s)} CREATE POLICY open_all ON ${n} USING (true);`);
    expect(await problemsOf(database.app, open.scope)).toEqual([[SCOPE_PROBLEM.foreignPolicy, open.name]]);
    await database.app.query(`DROP TABLE ${open.name}`);
    const narrowing = await table(
      (s, n) =>
        `${scopePolicySql(s)} CREATE POLICY narrow ON ${n} AS RESTRICTIVE USING (id > 0); ` +
        `CREATE POLICY reader_only ON ${n} TO ${database.roles.reader} USING (true);`,
    );
    expect(await problemsOf(database.app, narrowing.scope)).toEqual('ready');
    expect(await problemsOf(database.reader, narrowing.scope)).toEqual([
      [SCOPE_PROBLEM.foreignPolicy, narrowing.name],
    ]);
  });

  it('per-user rules go on top as RESTRICTIVE policies: the check is ready, and the scope rows narrow to the user', async () => {
    const userOf = "current_setting('app.user_id', true)";
    const { name, scope } = await table(
      (s, n) =>
        `${scopePolicySql(s)} CREATE POLICY per_user ON ${n} AS RESTRICTIVE ` +
        `USING (owner = ${userOf}) WITH CHECK (owner = ${userOf});`,
      'project_id uuid NOT NULL, owner text NOT NULL, body text NOT NULL',
    );
    await database.admin.query(
      `INSERT INTO ${name} (project_id, owner, body) VALUES ($1, 'u1', 'a.u1'), ($1, 'u2', 'a.u2'), ($2, 'u1', 'b.u1')`,
      [PROJECT.a, PROJECT.b],
    );
    expect(await problemsOf(database.app, scope)).toEqual('ready');
    const read = (user: string | null) =>
      withScope(
        database.appDb,
        scope,
        PROJECT.a,
        async (_tx, client) =>
          (await client.query<{ body: string }>(`SELECT body FROM ${name} ORDER BY body`)).rows.map(
            (row) => row.body,
          ),
        user === null ? {} : { localSettings: { 'app.user_id': user } },
      );
    // Control: the fixture holds rows of both users in scope A and a row of scope B.
    expect(await bodiesOf(database.admin, name)).toEqual(['a.u1', 'a.u2', 'b.u1']);
    expect(await read('u1')).toEqual(['a.u1']);
    expect(await read('u2')).toEqual(['a.u2']);
    expect(await read(null)).toEqual([]);
  });

  it('a scope column of the wrong type — a refusal', async () => {
    const { name, scope } = await table(undefined, 'project_id integer NOT NULL', SCOPE_COLUMN_TYPE.bigint);
    expect(await problemsOf(database.app, scope)).toEqual([[SCOPE_PROBLEM.columnMismatch, name]]);
  });

  it('a partition without protection — a refusal for the partition: a query directly to it passes its policies, not the parent', async () => {
    counter += 1;
    const name = `t${counter}`;
    const scope = scopeOf([name]);
    await database.app.query(
      `CREATE TABLE ${name} (id int NOT NULL, project_id uuid NOT NULL) PARTITION BY HASH (project_id); ${scopePolicySql(scope)}`,
    );
    await database.app.query(
      `CREATE TABLE ${name}_p0 PARTITION OF ${name} FOR VALUES WITH (MODULUS 2, REMAINDER 0)`,
    );
    await database.app.query(
      `CREATE TABLE ${name}_p1 PARTITION OF ${name} FOR VALUES WITH (MODULUS 2, REMAINDER 1); ${scopePolicySql(scope, { tables: [`${name}_p1`] })}`,
    );
    expect(await problemsOf(database.app, scope)).toEqual([
      [SCOPE_PROBLEM.policyMissing, `${name}/${name}_p0`],
      [SCOPE_PROBLEM.rlsDisabled, `${name}/${name}_p0`],
      [SCOPE_PROBLEM.truncatePrivilege, `${name}/${name}_p0`],
    ]);
    await database.app.query(scopePolicySql(scope, { tables: [`${name}_p0`] }));
    expect(await problemsOf(database.app, scope)).toEqual('ready');
  });

  it('the check cannot be performed (no TEMP privilege for the reference) — an undetermined refusal, not "ready"', async () => {
    const { scope } = await table();
    const { rows } = await database.admin.query<{ name: string }>('SELECT current_database() AS name');
    const name = rows[0]?.name as string;
    await database.admin.query(`REVOKE TEMP ON DATABASE ${name} FROM PUBLIC`);
    try {
      const reader = database.pool('reader', 1);
      expect(await problemsOf(reader, scope)).toEqual([[SCOPE_PROBLEM.undetermined, null]]);
    } finally {
      await database.admin.query(`GRANT TEMP ON DATABASE ${name} TO PUBLIC`);
    }
  });

  /**
   * The class "a handed-out connection without an 'error' handler": pg-pool removes its
   * handler while the connection is handed out, and a termination by the server between the
   * check queries (`pg_terminate_backend`, `idle_session_timeout`) gave an
   * unhandled 'error' — the process crashed. The window is made deterministic:
   * the check holds the first connection and waits for the second (`canonicalFrom` from a pool
   * occupied by the test), and at this moment the first connection is terminated.
   */
  it('the server terminated a handed-out connection between queries — an undetermined refusal, the process is alive, the connection did not return to the pool', async () => {
    const { scope } = await table();
    const applicationName = `scope-ready-${counter}`;
    const probe = new Pool({
      connectionString: database.urls.app,
      max: 1,
      application_name: applicationName,
    });
    const reference = new Pool({ connectionString: database.urls.app, max: 1 });
    const blocker = await reference.connect();
    try {
      const checking = assertScopeReady(probe, scope, { canonicalFrom: reference }).then(
        () => null,
        (reason: unknown) => reason,
      );
      // The check reached the second connection and waits for it: the first one is handed out and idle.
      for (let i = 0; i < 100 && reference.waitingCount === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(reference.waitingCount).toBe(1);
      let terminated = 0;
      for (let i = 0; i < 100 && terminated === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        const { rows } = await database.admin.query<{ pid: number }>(
          `SELECT pid FROM pg_stat_activity WHERE application_name = $1 AND state = 'idle'`,
          [applicationName],
        );
        for (const { pid } of rows) {
          await database.admin.query('SELECT pg_terminate_backend($1)', [pid]);
          terminated += 1;
        }
      }
      // A fixture control: exactly the check connection was terminated while it was handed out.
      expect(terminated).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 300));
      blocker.release();
      const error = await checking;
      expect(error).toBeInstanceOf(ScopeNotReadyError);
      expect((error as ScopeNotReadyError).problems.map((problem) => problem.code)).toContain(
        SCOPE_PROBLEM.undetermined,
      );
      // The terminated connection is destroyed, not returned to the pool.
      expect(probe.totalCount).toBe(0);
    } finally {
      await probe.end();
      await reference.end();
    }
  }, 30_000);

  it('the termination handler is removed on return: the pool connection after the checks has no foreign handlers', async () => {
    const { scope } = await table();
    const probe = new Pool({ connectionString: database.urls.app, max: 1 });
    try {
      expect(await problemsOf(probe, scope)).toEqual('ready');
      expect(await problemsOf(probe, scope)).toEqual('ready');
      const client = await probe.connect();
      try {
        // Control: this is the same connection through which both checks went.
        expect(probe.totalCount).toBe(1);
        expect(client.listenerCount('error')).toBe(0);
      } finally {
        client.release();
      }
    } finally {
      await probe.end();
    }
  });

  it('the refusal lists all reasons at once, as text and as codes', async () => {
    const { name } = await table(() => 'SELECT 1');
    const error = await assertScopeReady(database.admin, scopeOf([name, 'absent'])).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ScopeNotReadyError);
    const problems = (error as ScopeNotReadyError).problems;
    expect(problems.map((problem) => problem.code).sort()).toEqual(
      [
        SCOPE_PROBLEM.bypassRls,
        SCOPE_PROBLEM.policyMissing,
        SCOPE_PROBLEM.rlsDisabled,
        SCOPE_PROBLEM.superuser,
        SCOPE_PROBLEM.tableMissing,
        SCOPE_PROBLEM.truncatePrivilege,
      ].sort(),
    );
    expect(Object.isFrozen(problems)).toBe(true);
    expect((error as Error).message).toContain(`[${SCOPE_PROBLEM.tableMissing}] absent:`);
  });
});
