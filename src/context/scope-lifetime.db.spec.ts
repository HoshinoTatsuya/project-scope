import {
  CLIENT_MISUSE,
  PoolerIncompatibleError,
  SavepointUndoError,
  TransactionClientMisuseError,
} from '@hoshinotatsuya/pg-runtime';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';

import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { defineProjectScope } from '../scope/define-project-scope';
import { bodiesOf } from '../testing/bodies-of';
import { createScopeTables } from '../testing/create-scope-tables';
import { describeDb } from '../testing/describe-db';
import { PROJECT } from '../testing/project.constant';
import { rejectionOf } from '../testing/rejection-of';
import { createScopeTestDatabase } from '../testing/scope-test-database';
import type { ScopeTestDatabase } from '../testing/scope-test-database.type';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeTransactionOptions } from '../types/scope-transaction-options.type';
import { withCrossScope } from './with-cross-scope';
import { withScope } from './with-scope';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const INSERT = 'INSERT INTO items (project_id, body) VALUES ($1, $2)';

/**
 * When the scope context begins and ends: deferred triggers run under the scope of the work, a call started during
 * COMMIT takes its own path with its own context, a failed nested call touches nothing but its own writes, and the
 * options reach pg-runtime whatever object they come in.
 */
describeDb('withScope: the lifetime of the context [PG_TEST_URL required]', () => {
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
  });
  beforeEach(async () => {
    await createScopeTables(database, scope);
  });
  afterEach(async () => {
    await database.admin.query(`DROP OWNED BY ${database.roles.app}`);
  });
  afterAll(async () => {
    await database?.drop();
  });

  const quota = (): Promise<unknown> =>
    database.app.query(`
      CREATE FUNCTION quota() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN
        IF (SELECT count(*) FROM items) > 2 THEN RAISE EXCEPTION 'quota exceeded'; END IF;
        RETURN NULL;
      END$$;
      CREATE CONSTRAINT TRIGGER quota AFTER INSERT ON items DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION quota();
    `);
  /** A pool whose COMMIT reaches the server `ms` later: the window in which the work has ended and COMMIT has not. */
  const slowCommit = (pool: Pool, ms: number): Pool => {
    pool.on('connect', (client: PoolClient) => {
      const send = client.query.bind(client) as (...args: unknown[]) => unknown;
      (client as unknown as { query: unknown }).query = (...args: unknown[]): unknown =>
        args[0] === 'COMMIT' ? sleep(ms).then(() => send(...args)) : send(...args);
    });
    return pool;
  };

  it('a deferred constraint trigger that reads the table sees the scope of the work: the quota holds', async () => {
    await quota();
    // Control: a transaction written by hand with set_config(…, true) refuses the third item at COMMIT.
    const byHand = await database.app.connect();
    try {
      await byHand.query('BEGIN');
      await byHand.query("SELECT set_config('app.project_id', $1, true)", [PROJECT.a]);
      await byHand.query(INSERT, [PROJECT.a, 'a.3']);
      expect(String(await rejectionOf(byHand.query('COMMIT')))).toContain('quota exceeded');
    } finally {
      byHand.release(true);
    }
    const insertFor = (project: string, body: string): Promise<unknown> =>
      withScope(database.appDb, scope, project, (_tx, client) => client.query(INSERT, [project, body]));
    expect(String(await rejectionOf(insertFor(PROJECT.a, 'a.3')))).toContain('quota exceeded');
    // The twin: scope B has one item, its second one is within the quota.
    await insertFor(PROJECT.b, 'b.2');
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1', 'b.2']);
  });

  it('a deferred trigger of a cross-scope access work sees all rows, as the work does', async () => {
    await quota();
    const refusal = await rejectionOf(
      withCrossScope(database.maintenanceDb, scope, { reason: 'backfill of the items' }, (_tx, client) =>
        client.query(INSERT, [PROJECT.b, 'b.2']),
      ),
    );
    expect(String(refusal)).toContain('quota exceeded');
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });

  it('a nested withScope leaves deferred constraints to the outermost work: a row it fixes later is not refused early', async () => {
    await quota();
    await withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => {
      await withScope(database.appDb, scope, PROJECT.a, (_inner, inner) =>
        inner.query(INSERT, [PROJECT.a, 'a.3']),
      );
      await client.query("DELETE FROM items WHERE body = 'a.1'");
    });
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.2', 'a.3', 'b.1']);
  });

  it('a write the outer work makes while a nested call fails is never silently lost: the transaction is refused', async () => {
    const outcome = await withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => {
      const [, outer] = await Promise.allSettled([
        withScope(database.appDb, scope, PROJECT.a, async (_inner, inner) => {
          await inner.query(INSERT, [PROJECT.a, 'nested']);
          await sleep(200);
          throw new Error('refused by the application');
        }),
        sleep(100).then(() => client.query(INSERT, [PROJECT.a, 'outer'])),
      ]);
      return outer.status;
    }).catch((error: unknown) => error);
    expect(outcome).toBeInstanceOf(SavepointUndoError);
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });

  it('withScope started while the previous one commits runs with its own context, not over all scopes', async () => {
    const db = drizzle({ client: slowCommit(database.pool('maintenance', 2), 400) });
    // Control: this role without a context sees every scope, so a lost context would show.
    expect(await bodiesOf(database.maintenance, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
    const read = (project: string): Promise<string[]> =>
      withScope(db, scope, project, async (_tx, client) =>
        (await client.query<{ body: string }>('SELECT body FROM items ORDER BY body')).rows.map(
          (row) => row.body,
        ),
      );
    let same: Promise<string[]> | undefined;
    let other: Promise<string[]> | undefined;
    await withScope(db, scope, PROJECT.a, async () => {
      same = sleep(150).then(() => read(PROJECT.a));
      other = sleep(150).then(() => read(PROJECT.b));
      await Promise.resolve();
    });
    expect(await same).toEqual(['a.1', 'a.2']);
    expect(await other).toEqual(['b.1']);
  });

  it('withScope started while the deferred triggers of the finished work run is a clear refusal', async () => {
    await database.app.query(`
      CREATE FUNCTION slow() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN PERFORM pg_sleep(0.4); RETURN NULL; END$$;
      CREATE CONSTRAINT TRIGGER slow AFTER INSERT ON notes DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION slow();
    `);
    let ran = false;
    let late: Promise<unknown> = Promise.resolve();
    await withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => {
      await client.query("INSERT INTO notes (project_id, body) VALUES ($1, 'x')", [PROJECT.a]);
      late = sleep(150).then(() =>
        rejectionOf(
          withScope(database.appDb, scope, PROJECT.a, () => {
            ran = true;
            return Promise.resolve();
          }),
        ),
      );
    });
    const refusal = await late;
    expect(refusal).toBeInstanceOf(TransactionClientMisuseError);
    expect((refusal as TransactionClientMisuseError).misuse).toBe(CLIENT_MISUSE.afterEnd);
    expect(ran).toBe(false);
    expect(await bodiesOf(database.admin, 'notes')).toEqual(['a.note', 'b.note', 'x']);
  });

  it('options from a class with getters or a prototype keep their values: the pooler filter stays on', async () => {
    class PoolerOptions {
      get transactionPooler(): boolean {
        return true;
      }
    }
    const inherited = Object.create({ transactionPooler: true }) as ScopeTransactionOptions;
    for (const options of [new PoolerOptions(), inherited, { transactionPooler: true }]) {
      expect(
        await rejectionOf(
          withScope(
            database.appDb,
            scope,
            PROJECT.a,
            (_tx, client) => client.query('SET search_path = pg_catalog'),
            options,
          ),
        ),
      ).toBeInstanceOf(PoolerIncompatibleError);
    }
  });

  it('wrapFailure of a class instance keeps its this', async () => {
    class Wrapping {
      private readonly label = 'wrapped by the class';
      wrapFailure(): Error {
        return new Error(this.label);
      }
    }
    const refusal = await rejectionOf(
      withScope(
        database.appDb,
        scope,
        PROJECT.a,
        () => Promise.reject(new Error('inner')),
        new Wrapping() as unknown as ScopeTransactionOptions,
      ),
    );
    expect(String(refusal)).toContain('wrapped by the class');
  });

  it('options and localSettings of a wrong kind are a refusal before the work, for both functions', async () => {
    const thenable: unknown = JSON.parse('{"then": 1}');
    const wrongOptions = [Promise.resolve({}), thenable, [], new Map(), null, 'x'];
    const wrongSettings = [
      Promise.resolve({}),
      thenable,
      new Map([['app.user_id', '1']]),
      ['app.user_id'],
      'x',
    ];
    const cases: [unknown, string][] = [
      ...wrongOptions.map((options): [unknown, string] => [options, 'options must be an object']),
      ...wrongSettings.map((localSettings): [unknown, string] => [
        { localSettings },
        'localSettings must be a plain object',
      ]),
    ];
    let runs = 0;
    const work = (): Promise<void> => {
      runs += 1;
      return Promise.resolve();
    };
    for (const [options, text] of cases) {
      const wrong = options as ScopeTransactionOptions;
      expect(String(await rejectionOf(withScope(database.appDb, scope, PROJECT.a, work, wrong)))).toContain(
        `withScope: ${text}`,
      );
      expect(
        String(
          await rejectionOf(
            withCrossScope(database.maintenanceDb, scope, { reason: 'checks of the options' }, work, wrong),
          ),
        ),
      ).toContain(`withCrossScope: ${text}`);
    }
    expect(runs).toBe(0);
    await withScope(database.appDb, scope, PROJECT.a, work, { localSettings: { 'app.user_id': '1' } });
    await withScope(database.appDb, scope, PROJECT.a, work, { localSettings: {} });
    expect(runs).toBe(2);
  });
});
