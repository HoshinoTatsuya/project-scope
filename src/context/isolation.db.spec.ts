import {
  CommitRolledBackError,
  PoolerIncompatibleError,
  SESSION_BASELINE,
  SessionStateLeakError,
  TransactionClientMisuseError,
  transactionKeepingFailure,
} from '@hoshinotatsuya/pg-runtime';
import { DrizzleQueryError, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';

import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { ScopeConflictError } from '../errors/scope-conflict.error';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import { bodiesOf } from '../testing/bodies-of';
import { createScopeTables } from '../testing/create-scope-tables';
import { describeDb } from '../testing/describe-db';
import { PROJECT } from '../testing/project.constant';
import { rejectionOf } from '../testing/rejection-of';
import { createScopeTestDatabase } from '../testing/scope-test-database';
import type { ScopeTestDatabase } from '../testing/scope-test-database.type';
import { sessionSetByExecute } from '../testing/session-set-by-execute';
import type { ProjectScope } from '../types/project-scope.type';
import { withCrossScope } from './with-cross-scope';
import { withScope } from './with-scope';

const bodies = async (client: PoolClient, table = 'items'): Promise<string[]> => {
  const { rows } = await client.query<{ body: string }>(`SELECT body FROM ${table} ORDER BY body`);
  return rows.map((row) => row.body);
};

const pidOf = async (queryable: Pool | PoolClient): Promise<number> => {
  const { rows } = await queryable.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  return rows[0]?.pid ?? -1;
};

/** A refusal is a Postgres error with this SQLSTATE (42501 — an RLS policy violation). */
const sqlStateOf = (error: unknown): string | undefined => (error as { code?: string }).code;

/**
 * Everything runs under the APPLICATION ROLE, which is also the OWNER of the tables: without FORCE it
 * would not pass the policies, and removing FORCE must go red here.
 */
describeDb('scope isolation under the application role [PG_TEST_URL required]', () => {
  let database: ScopeTestDatabase;
  let scope: ProjectScope;

  beforeAll(async () => {
    database = await createScopeTestDatabase();
    scope = defineProjectScope({
      setting: 'app.project_id',
      column: 'project_id',
      columnType: SCOPE_COLUMN_TYPE.uuid,
      tables: ['items', 'notes'],
      maintenanceRole: database.roles.maintenance,
    });
    await createScopeTables(database, scope);
  });
  afterAll(async () => {
    await database?.drop();
  });

  const visible = (scopeId: string, table = 'items', db = database.appDb) =>
    withScope(db, scope, scopeId, async (_tx, client) => bodies(client, table));

  it('fixture: the application role owns the tables, and the superuser sees all rows', async () => {
    const { rows } = await database.admin.query<{ owner: string }>(
      "SELECT tableowner AS owner FROM pg_tables WHERE tablename IN ('items', 'notes') ORDER BY tablename",
    );
    expect(rows).toEqual([{ owner: database.roles.app }, { owner: database.roles.app }]);
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });

  it('a forgotten WHERE: each scope sees exactly its own rows in each table', async () => {
    expect(await visible(PROJECT.a)).toEqual(['a.1', 'a.2']);
    expect(await visible(PROJECT.b)).toEqual(['b.1']);
    expect(await visible(PROJECT.empty)).toEqual([]);
    expect(await visible(PROJECT.a, 'notes')).toEqual(['a.note']);
    expect(await visible(PROJECT.b, 'notes')).toEqual(['b.note']);
    // An explicit filter on another scope inside one's own — nothing either.
    const foreign = await withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => {
      const { rows } = await client.query('SELECT body FROM items WHERE project_id = $1', [PROJECT.b]);
      return rows;
    });
    expect(foreign).toEqual([]);
  });

  it('a drizzle query in a scope transaction — the same selection', async () => {
    const rows = await withScope(database.appDb, scope, PROJECT.b, async (tx) => {
      const result = await tx.execute<{ body: string }>(sql`SELECT body FROM items ORDER BY body`);
      return result.rows.map((row) => row.body);
    });
    expect(rows).toEqual(['b.1']);
  });

  it('an INSERT of a row of another scope — a policy refusal (42501), the row did not appear', async () => {
    const error = await rejectionOf(
      withScope(database.appDb, scope, PROJECT.a, (_tx, client) =>
        client.query("INSERT INTO items (project_id, body) VALUES ($1, 'stolen')", [PROJECT.b]),
      ),
    );
    expect(sqlStateOf(error)).toBe('42501');
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });

  it('UPDATE: other scopes rows are untouched, moving one own row into another scope — a WITH CHECK refusal', async () => {
    const touched = await withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => {
      const result = await client.query("UPDATE items SET body = body || '!' WHERE project_id = $1", [
        PROJECT.b,
      ]);
      return result.rowCount;
    });
    expect(touched).toBe(0);
    const error = await rejectionOf(
      withScope(database.appDb, scope, PROJECT.a, (_tx, client) =>
        client.query("UPDATE items SET project_id = $1 WHERE body = 'a.1'", [PROJECT.b]),
      ),
    );
    expect(sqlStateOf(error)).toBe('42501');
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });

  it('DELETE without WHERE deletes only the rows of its own scope', async () => {
    const rollback = new Error('rollback of the check');
    let deleted: number | null = -1;
    const outcome = await rejectionOf(
      withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => {
        deleted = (await client.query('DELETE FROM items')).rowCount;
        throw rollback;
      }),
    );
    expect(outcome).toBe(rollback);
    expect(deleted).toBe(2);
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });

  it('without context — zero rows and a write refusal, in a transaction and outside of it', async () => {
    expect(await bodiesOf(database.app, 'items')).toEqual([]);
    expect(await bodiesOf(database.app, 'notes')).toEqual([]);
    const inTransaction = await transactionKeepingFailure(database.appDb, async (_tx, client) =>
      bodies(client),
    );
    expect(inTransaction).toEqual([]);
    const error = await rejectionOf(
      database.app.query("INSERT INTO items (project_id, body) VALUES ($1, 'orphan')", [PROJECT.a]),
    );
    expect(sqlStateOf(error)).toBe('42501');
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });

  it('the context does not go to the next owner of a pool connection (SET LOCAL)', async () => {
    const single = database.pool('app', 1);
    const db = drizzle({ client: single });
    const inside = await withScope(db, scope, PROJECT.a, async (_tx, client) => ({
      pid: await pidOf(client),
      rows: await bodies(client),
    }));
    const { rows } = await single.query<{ context: string | null }>(
      "SELECT current_setting('app.project_id', true) AS context",
    );
    // The same connection: otherwise the check is not about the connection neighbour.
    expect(await pidOf(single)).toBe(inside.pid);
    expect(inside.rows).toEqual(['a.1', 'a.2']);
    expect(rows[0]?.context ?? '').toBe('');
    expect(await bodiesOf(single, 'items')).toEqual([]);
  });

  it('the pooler scenario: one connection in turn for different scopes — each one sees only its own', async () => {
    const single = database.pool('app', 1);
    const db = drizzle({ client: single });
    const order = [PROJECT.a, PROJECT.b, PROJECT.a, PROJECT.empty, PROJECT.b];
    const seen: { pid: number; rows: string[] }[] = [];
    for (const project of order) {
      seen.push(
        await withScope(db, scope, project, async (_tx, client) => ({
          pid: await pidOf(client),
          rows: await bodies(client),
        })),
      );
      // Between the transactions — a query without context on the same connection.
      seen.push({ pid: await pidOf(single), rows: await bodiesOf(single, 'items') });
    }
    expect(new Set(seen.map((entry) => entry.pid)).size).toBe(1);
    expect(seen.map((entry) => entry.rows)).toEqual([
      ['a.1', 'a.2'],
      [],
      ['b.1'],
      [],
      ['a.1', 'a.2'],
      [],
      [],
      [],
      ['b.1'],
      [],
    ]);
  });

  it('parallel transactions of different scopes at the same time: each one sees only its own (by sets)', async () => {
    const parallel = database.pool('app', 10);
    const db = drizzle({ client: parallel });
    try {
      await Promise.all(
        Array.from({ length: 10 }, (_, index) => {
          const project = index % 2 === 0 ? PROJECT.a : PROJECT.b;
          return withScope(db, scope, project, (_tx, client) =>
            client.query('INSERT INTO items (project_id, body) VALUES ($1, $2)', [
              project,
              `p-${project === PROJECT.a ? 'a' : 'b'}-${index}`,
            ]),
          );
        }),
      );
      // A barrier: all ten transactions are open at the same time before reading.
      let arrived = 0;
      let release: () => void = () => undefined;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, index) => {
          const project = index % 2 === 0 ? PROJECT.a : PROJECT.b;
          return withScope(db, scope, project, async (_tx, client) => {
            arrived += 1;
            if (arrived === 10) {
              release();
            }
            await barrier;
            return { project, pid: await pidOf(client), rows: new Set(await bodies(client)) };
          });
        }),
      );
      const expected = {
        [PROJECT.a]: new Set(['a.1', 'a.2', 'p-a-0', 'p-a-2', 'p-a-4', 'p-a-6', 'p-a-8']),
        [PROJECT.b]: new Set(['b.1', 'p-b-1', 'p-b-3', 'p-b-5', 'p-b-7', 'p-b-9']),
      };
      expect(new Set(results.map((result) => result.pid)).size).toBe(10);
      for (const result of results) {
        expect(result.rows).toEqual(expected[result.project]);
      }
    } finally {
      await database.admin.query("DELETE FROM items WHERE body LIKE 'p-%'");
    }
  });

  it('a nested withScope: the same scope is a savepoint, another one is a ScopeConflictError', async () => {
    const same = await withScope(database.appDb, scope, PROJECT.a, () =>
      withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => bodies(client)),
    );
    expect(same).toEqual(['a.1', 'a.2']);
    const conflict = await rejectionOf(
      withScope(database.appDb, scope, PROJECT.a, () =>
        withScope(database.appDb, scope, PROJECT.b, async (_tx, client) => bodies(client)),
      ),
    );
    expect(conflict).toBeInstanceOf(ScopeConflictError);
    // Scope values do not get into the refusal text: it goes to logs.
    expect(String(conflict)).not.toContain(PROJECT.b);
    expect(String(conflict)).not.toContain(PROJECT.a);
    // Another scope on another pool is a refusal too: one call chain — one scope.
    const otherPool = drizzle({ client: database.pool('app', 1) });
    const crossPool = await rejectionOf(
      withScope(database.appDb, scope, PROJECT.a, () => visible(PROJECT.b, 'items', otherPool)),
    );
    expect(crossPool).toBeInstanceOf(ScopeConflictError);
  });

  it('nested withScope calls started together (Promise.all): the rollback of one does not erase what its neighbour wrote', async () => {
    const insert = (client: PoolClient, body: string) =>
      client.query('INSERT INTO items (project_id, body) VALUES ($1, $2)', [PROJECT.a, body]);
    const settled = await withScope(database.appDb, scope, PROJECT.a, async () =>
      Promise.allSettled([
        withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => {
          await insert(client, 'a.refused');
          await client.query('SELECT pg_sleep(0.05)');
          throw new Error('refused by the application');
        }),
        withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => insert(client, 'a.kept')),
      ]),
    );
    try {
      expect(settled.map((result) => result.status)).toEqual(['rejected', 'fulfilled']);
      expect(String((settled[0] as PromiseRejectedResult).reason)).toContain('refused by the application');
      expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'a.kept', 'b.1']);
    } finally {
      await database.admin.query("DELETE FROM items WHERE body IN ('a.kept', 'a.refused')");
    }
  });

  it('another scope on THE SAME pool inside a scope work — ScopeConflictError: two scopes in one transaction', async () => {
    const tenant = defineProjectScope({
      setting: 'app.tenant_id',
      column: 'project_id',
      columnType: SCOPE_COLUMN_TYPE.uuid,
      tables: ['items'],
    });
    const error = await rejectionOf(
      withScope(database.appDb, scope, PROJECT.a, () =>
        withScope(database.appDb, tenant, PROJECT.a, async (_tx, client) => bodies(client)),
      ),
    );
    expect(error).toBeInstanceOf(ScopeConflictError);
    // A refusal BEFORE the savepoint, not later through the context check of another parameter.
    expect(String(error)).toContain('on the same pool: two scopes in one transaction');
  });

  it('a continuation scheduled from the work is not bound to the scope after its end', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let later: Promise<string[]> = Promise.resolve([]);
    await withScope(database.appDb, scope, PROJECT.a, async () => {
      later = gate.then(() => visible(PROJECT.b));
    });
    release();
    expect(await later).toEqual(['b.1']);
  });

  it('a nested withScope of the same scope on ANOTHER pool — its own transaction on its own connection, with the context', async () => {
    const otherPool = drizzle({ client: database.pool('app', 1) });
    const seen = await withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => {
      const outerPid = await pidOf(client);
      const inner = await withScope(otherPool, scope, PROJECT.a, async (_innerTx, innerClient) => ({
        pid: await pidOf(innerClient),
        rows: await bodies(innerClient),
      }));
      return { outerPid, inner };
    });
    expect(seen.inner.pid).not.toBe(seen.outerPid);
    expect(seen.inner.rows).toEqual(['a.1', 'a.2']);
  });

  it('the cross-scope access role in withScope sees and writes only its own scope', async () => {
    const seen = await withScope(database.maintenanceDb, scope, PROJECT.a, async (_tx, client) => ({
      rows: await bodies(client),
      touched: (await client.query("UPDATE items SET body = body || '!' WHERE project_id = $1", [PROJECT.b]))
        .rowCount,
    }));
    expect(seen).toEqual({ rows: ['a.1', 'a.2'], touched: 0 });
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });

  it('a session set_config and SET in the work do not go to the next owner of the connection', async () => {
    const single = database.pool('app', 1);
    const db = drizzle({ client: single });
    await withScope(db, scope, PROJECT.a, (_tx, client) =>
      client.query("SELECT set_config('app.project_id', $1, false)", [PROJECT.a]),
    );
    expect(await bodiesOf(single, 'items')).toEqual([]);
    await withScope(db, scope, PROJECT.b, (_tx, client) =>
      client.query(`SET app.project_id = '${PROJECT.b}'`),
    );
    expect(await bodiesOf(single, 'items')).toEqual([]);
  });

  it('a work that changed the context — ScopeConflictError: the nested one is rolled back, the outer stays in its scope', async () => {
    const outcome = await withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => {
      const nested = await rejectionOf(
        withScope(database.appDb, scope, PROJECT.a, (_inner, innerClient) =>
          innerClient.query("SELECT set_config('app.project_id', $1, true)", [PROJECT.b]),
        ),
      );
      return { nested, rows: await bodies(client) };
    });
    expect(outcome.nested).toBeInstanceOf(ScopeConflictError);
    expect(outcome.rows).toEqual(['a.1', 'a.2']);
    const own = await rejectionOf(
      withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => {
        await client.query("INSERT INTO items (project_id, body) VALUES ($1, 'switched')", [PROJECT.a]);
        await client.query("SELECT set_config('app.project_id', $1, true)", [PROJECT.b]);
      }),
    );
    expect(own).toBeInstanceOf(ScopeConflictError);
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });

  it('a cross-scope access reason set in a scope work — ScopeConflictError, the write of the work is rolled back', async () => {
    const forged = await rejectionOf(
      withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => {
        await client.query("INSERT INTO items (project_id, body) VALUES ($1, 'forged')", [PROJECT.a]);
        await client.query("SELECT set_config($1, 'nightly cleanup (forged)', true)", [scope.reasonSetting]);
      }),
    );
    expect(forged).toBeInstanceOf(ScopeConflictError);
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });

  it('a work that caught a query error — a transaction rollback (CommitRolledBackError), not a context check error', async () => {
    const outcome = await rejectionOf(
      withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => {
        await client.query('SELECT 1 / 0').catch(() => undefined);
        return 'returned success';
      }),
    );
    expect(outcome).toBeInstanceOf(CommitRolledBackError);
  });

  it('a nested withScope (a savepoint): localSettings with a role change or a scope parameter is a refusal of THIS function, the role and the scope of the outer work stay the same', async () => {
    const outcomes: string[] = [];
    const after = await withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => {
      for (const forbidden of [
        { role: database.roles.reader },
        { Session_Authorization: database.roles.reader },
        { 'app.project_id': PROJECT.b },
        { [scope.reasonSetting]: 'a forged reason' },
      ]) {
        const error = await rejectionOf(
          withScope(database.appDb, scope, PROJECT.a, async () => undefined, { localSettings: forbidden }),
        );
        outcomes.push(
          String(error).includes(`localSettings.${Object.keys(forbidden)[0]}`) ? 'refused' : String(error),
        );
      }
      const { rows } = await client.query<{ role: string; context: string }>(
        "SELECT current_user::text AS role, current_setting('app.project_id', true) AS context",
      );
      return { ...rows[0], bodies: await bodies(client) };
    });
    expect({ outcomes, after }).toEqual({
      outcomes: ['refused', 'refused', 'refused', 'refused'],
      after: { role: database.roles.app, context: PROJECT.a, bodies: ['a.1', 'a.2'] },
    });
  });

  it('the scope value is checked before the query; localSettings with the scope parameter is a refusal', async () => {
    let queries = 0;
    const counting = database.pool('app', 1);
    counting.on('acquire', () => {
      queries += 1;
    });
    const db = drizzle({ client: counting });
    for (const bad of ['', '   ', 'not-a-uuid', `${PROJECT.a}\0`]) {
      const error = await rejectionOf(withScope(db, scope, bad, async () => undefined));
      expect(String(error)).toContain('scope value app.project_id');
    }
    const reserved = await rejectionOf(
      withScope(db, scope, PROJECT.a, async () => undefined, {
        localSettings: { 'app.project_id': PROJECT.b },
      }),
    );
    expect(String(reserved)).toContain('localSettings.app.project_id');
    // Postgres does not distinguish the case of parameter names; a transaction role change is a parameter too.
    for (const forbidden of [
      { 'App.Project_Id': PROJECT.b },
      { [scope.reasonSetting.toUpperCase()]: 'a forged reason' },
      { role: database.roles.reader },
      { session_authorization: database.roles.reader },
    ]) {
      const error = await rejectionOf(
        withScope(db, scope, PROJECT.a, async () => undefined, { localSettings: forbidden }),
      );
      expect(String(error)).toContain(`localSettings.${Object.keys(forbidden)[0]}`);
    }
    expect(queries).toBe(0);
  });

  /**
   * The connection parameters the work sees: the pid (the same connection), what
   * the connect handler sets, and an own `app.*` parameter (Postgres does not
   * show it in `pg_settings`, and the pg-runtime baseline does not restore it).
   */
  const connectionSettings = async (pool: Pool): Promise<Record<string, string>> =>
    (
      await pool.query<Record<string, string>>(
        `SELECT pg_backend_pid()::text AS pid, current_setting('search_path') AS search_path,
                current_setting('TimeZone') AS time_zone, current_setting('application_name') AS application_name,
                current_setting('work_mem') AS work_mem, current_setting('statement_timeout') AS statement_timeout,
                coalesce(current_setting('app.flavor', true), '') AS flavor`,
      )
    ).rows[0] ?? {};

  /** A pool of one connection whose connect handler sets session parameters with SET. */
  const poolSettingOnConnect = (url: string): Pool => {
    const pool = new Pool({ connectionString: url, max: 1 });
    pool.on('connect', (client) => {
      client
        .query(
          `SET search_path TO scope_on_connect, public; SET TimeZone TO 'America/Sao_Paulo';
           SET application_name TO 'scope-on-connect'; SET work_mem TO '7MB'; SET app.flavor TO 'connect'`,
        )
        .catch(() => undefined);
    });
    return pool;
  };

  const ON_CONNECT = {
    search_path: 'scope_on_connect, public',
    time_zone: 'America/Sao_Paulo',
    application_name: 'scope-on-connect',
    work_mem: '7MB',
    flavor: 'connect',
  } as const;

  for (const [name, role, run] of [
    [
      'withScope',
      'app',
      (db: NodePgDatabase & { $client: Pool }) => withScope(db, scope, PROJECT.a, async () => undefined),
    ],
    [
      'withCrossScope',
      'maintenance',
      (db: NodePgDatabase & { $client: Pool }) =>
        withCrossScope(db, scope, { reason: 'a check of the baseline' }, async () => undefined),
    ],
  ] as const) {
    it(`the connection cleanup after ${name} returns it to the state after connect: a SET from on(connect) stays (an own app.* does not, the pg-runtime limit is named in the README)`, async () => {
      const pool = poolSettingOnConnect(database.urls[role]);
      try {
        const before = await connectionSettings(pool);
        expect(before).toMatchObject(ON_CONNECT);
        await run(drizzle({ client: pool }));
        // The same connection (pid), the connect parameters are in place; the own app.flavor is erased by the cleanup.
        expect(await connectionSettings(pool)).toEqual({ ...before, flavor: '' });
        // The second work on the same connection: the baseline is the snapshot of the first checkout, not of the previous cleanup.
        await run(drizzle({ client: pool }));
        expect(await connectionSettings(pool)).toEqual({ ...before, flavor: '' });
      } finally {
        await pool.end();
      }
    });
  }

  it('sessionBaseline: defaults are passed to pg-runtime as is: cleanup to the session defaults', async () => {
    const pool = poolSettingOnConnect(database.urls.app);
    try {
      const before = await connectionSettings(pool);
      expect(before).toMatchObject(ON_CONNECT);
      await withScope(drizzle({ client: pool }), scope, PROJECT.a, async () => undefined, {
        sessionBaseline: SESSION_BASELINE.defaults,
      });
      expect(await connectionSettings(pool)).toEqual({
        ...before,
        search_path: '"$user", public',
        application_name: '',
        work_mem: '4MB',
        flavor: '',
        time_zone: expect.not.stringMatching(/^America\/Sao_Paulo$/),
      });
    } finally {
      await pool.end();
    }
  });

  it('the connection cleanup: the startup packet parameters (options, application_name) and ALTER ROLE … SET survive withScope', async () => {
    const { role } = await database.extraRole('baseline');
    await database.admin.query(`ALTER ROLE ${role} SET statement_timeout = '7s'`);
    const url = new URL(database.urls.app);
    url.username = role;
    const started = new Pool({
      connectionString: url.toString(),
      max: 1,
      options: '-c search_path=scope_kept,public -c TimeZone=Asia/Tokyo',
      application_name: 'scope-service',
    });
    try {
      const before = await connectionSettings(started);
      expect(before).toMatchObject({
        search_path: 'scope_kept,public',
        time_zone: 'Asia/Tokyo',
        application_name: 'scope-service',
        statement_timeout: '7s',
      });
      await withScope(drizzle({ client: started }), scope, PROJECT.a, async () => undefined);
      expect(await connectionSettings(started)).toEqual(before);
    } finally {
      await started.end();
    }
  });

  it('a temporary table and a WITH HOLD cursor of the work of scope A do not go to the work of scope B on the same connection', async () => {
    const single = drizzle({ client: database.pool('app', 1) });
    await withScope(single, scope, PROJECT.a, async (_tx, client) => {
      await client.query('CREATE TEMP TABLE staging (body text)');
      await client.query('INSERT INTO staging SELECT body FROM items');
      await client.query('DECLARE held CURSOR WITH HOLD FOR SELECT body FROM items');
    });
    const left = await withScope(single, scope, PROJECT.b, async (_tx, client) => {
      const { rows } = await client.query<{ staging: string | null }>(
        "SELECT to_regclass('pg_temp.staging')::text AS staging",
      );
      return rows[0]?.staging;
    });
    expect(left).toBeNull();
    const cursor = await rejectionOf(
      withScope(single, scope, PROJECT.b, (_tx, client) => client.query('FETCH ALL FROM held')),
    );
    expect(sqlStateOf(cursor)).toBe('34000');
    // The cleanup cannot be turned off: the state of one scope would go to another (JS without types is refused by the runtime).
    const refused = await rejectionOf(
      withScope(single, scope, PROJECT.a, async () => undefined, { resetSession: false } as never),
    );
    expect(String(refused)).toContain('resetSession: false');
  });

  it('a query deferred by the work is refused after the work returned: neither a write nor a session context passes the check', async () => {
    const single = database.pool('app', 1);
    let late: Promise<unknown> = Promise.resolve();
    await withScope(drizzle({ client: single }), scope, PROJECT.a, async (_tx, client) => {
      setImmediate(() => {
        late = Promise.resolve().then(() =>
          Promise.all([
            client.query("SELECT set_config('app.project_id', $1, false)", [PROJECT.b]),
            client.query("UPDATE items SET body = body || ' (late)'"),
          ]),
        );
      });
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(await rejectionOf(late)).toBeInstanceOf(TransactionClientMisuseError);
    expect(await bodiesOf(single, 'items')).toEqual([]);
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });

  it('under transactionPooler a session set_config bypassing the text filter (EXECUTE in DO) does not stay for a neighbour', async () => {
    const single = database.pool('app', 1);
    const inWork = await withScope(
      drizzle({ client: single }),
      scope,
      PROJECT.a,
      async (_tx, client) => {
        await client.query(sessionSetByExecute('app.project_id', PROJECT.a));
        const { rows } = await client.query<{ value: string }>(
          "SELECT current_setting('app.project_id') AS value",
        );
        return rows[0]?.value;
      },
      { transactionPooler: true },
    );
    // The filter let it through: the value is set in the work (otherwise the check below would prove nothing).
    expect(inWork).toBe(PROJECT.a);
    expect(await bodiesOf(single, 'items')).toEqual([]);
    expect(
      (
        await single.query<{ value: string | null }>(
          "SELECT current_setting('app.project_id', true) AS value",
        )
      ).rows[0]?.value,
    ).toBe('');
  });

  it('transactionPooler with sessionStateCheck: false drops the session probe only: the scope stays transaction-local, the text filter still refuses, session state past the filter is no longer reported', async () => {
    const single = database.pool('app', 1);
    const db = drizzle({ client: single });
    const noProbe = { transactionPooler: true, sessionStateCheck: false } as const;
    const inWork = await withScope(
      db,
      scope,
      PROJECT.a,
      async (_tx, client) => {
        await client.query(sessionSetByExecute('app.project_id', PROJECT.a));
        const { rows } = await client.query<{ value: string }>(
          "SELECT current_setting('app.project_id') AS value",
        );
        return rows[0]?.value;
      },
      noProbe,
    );
    // The value was set past the filter (otherwise the next line would prove nothing) and did not stay on the connection.
    expect(inWork).toBe(PROJECT.a);
    expect(await bodiesOf(single, 'items')).toEqual([]);
    const filtered = await rejectionOf(
      withScope(
        db,
        scope,
        PROJECT.a,
        (_tx, client) => client.query("SELECT set_config('app.project_id', $1, false)", [PROJECT.b]),
        noProbe,
      ),
    );
    expect(filtered).toBeInstanceOf(PoolerIncompatibleError);
    // What the probe adds: a built-in setting changed past the text filter. Reported with the probe, silent without it.
    const searchPath = "DO $$BEGIN EXECUTE 'SET search_path TO public, pg_catalog'; END$$";
    try {
      const probed = await rejectionOf(
        withScope(db, scope, PROJECT.a, (_tx, client) => client.query(searchPath), {
          transactionPooler: true,
        }),
      );
      expect(probed).toBeInstanceOf(SessionStateLeakError);
      await single.query('RESET search_path');
      await expect(
        withScope(
          db,
          scope,
          PROJECT.a,
          async (_tx, client) => {
            await client.query(searchPath);
            return 'committed';
          },
          noProbe,
        ),
      ).resolves.toBe('committed');
      expect(
        (await single.query<{ path: string }>("SELECT current_setting('search_path') AS path")).rows[0]?.path,
      ).toBe('public, pg_catalog');
    } finally {
      await single.query('RESET search_path');
    }
  });

  it('under transactionPooler a session SET sent through tx reaches the caller as PoolerIncompatibleError itself (drizzle error in queryError), at the top level and in a nested withScope', async () => {
    const single = database.pool('app', 1);
    const db = drizzle({ client: single });
    const sessionSet = sql.raw(`SET app.project_id = '${PROJECT.b}'`);
    const top = await rejectionOf(
      withScope(db, scope, PROJECT.a, (tx) => tx.execute(sessionSet), { transactionPooler: true }),
    );
    const nested = await rejectionOf(
      withScope(
        db,
        scope,
        PROJECT.a,
        () => withScope(db, scope, PROJECT.a, (tx) => tx.execute(sessionSet), { transactionPooler: true }),
        { transactionPooler: true },
      ),
    );
    for (const refused of [top, nested]) {
      // Not drizzle's wrapper: pg-runtime 0.11 takes its own refusal out of DrizzleQueryError.
      expect(refused).toBeInstanceOf(PoolerIncompatibleError);
      const { queryError } = refused as PoolerIncompatibleError;
      expect(queryError).toBeInstanceOf(DrizzleQueryError);
      expect(queryError?.query).toContain('SET app.project_id');
      expect(queryError?.cause).toBe(refused);
    }
    // Refused before sending: the connection has no session value of the scope.
    expect(
      (
        await single.query<{ value: string | null }>(
          "SELECT current_setting('app.project_id', true) AS value",
        )
      ).rows[0]?.value ?? '',
    ).toBe('');
  });

  it('TRUNCATE in a scope work is a server refusal: the privilege is revoked by a migration, the rows of all scopes are in place', async () => {
    const error = await rejectionOf(
      withScope(database.appDb, scope, PROJECT.a, (_tx, client) => client.query('TRUNCATE items')),
    );
    expect(sqlStateOf(error)).toBe('42501');
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });
});

/**
 * The "not set" sentinel: after the first transaction with a context the parameter exists in the session
 * and equals '' — and a row with an empty scope (text) would match it
 * if the policy compared without NULLIF.
 */
describeDb('an empty text scope does not match "not set" [PG_TEST_URL required]', () => {
  let database: ScopeTestDatabase;
  let scope: ProjectScope;

  beforeAll(async () => {
    database = await createScopeTestDatabase();
    scope = defineProjectScope({
      setting: 'app.tenant',
      column: 'tenant',
      columnType: SCOPE_COLUMN_TYPE.text,
      tables: ['labels'],
    });
    await database.app.query(
      `CREATE TABLE labels (tenant text NOT NULL, body text NOT NULL); ${scopePolicySql(scope)}`,
    );
    await database.admin.query("INSERT INTO labels VALUES ('', 'empty-tenant'), ('x', 'x.1')");
  });
  afterAll(async () => {
    await database?.drop();
  });

  it('before and after a transaction with a context a query without context does not see the row with an empty scope', async () => {
    const single = database.pool('app', 1);
    expect(await bodiesOf(single, 'labels')).toEqual([]);
    const inside = await withScope(drizzle({ client: single }), scope, 'x', async (_tx, client) =>
      bodies(client, 'labels'),
    );
    expect(inside).toEqual(['x.1']);
    const { rows } = await single.query<{ context: string | null }>(
      "SELECT current_setting('app.tenant', true) AS context",
    );
    expect(rows[0]?.context).toBe('');
    expect(await bodiesOf(single, 'labels')).toEqual([]);
    expect(await bodiesOf(database.admin, 'labels')).toEqual(['empty-tenant', 'x.1']);
  });
});
