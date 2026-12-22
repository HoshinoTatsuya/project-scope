import { Client, Pool } from 'pg';

import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import { ScopeNotReadyError } from '../errors/scope-not-ready.error';
import { defineProjectScope } from '../scope/define-project-scope';
import type { CliFixture } from '../testing/cli-fixture.type';
import { createCliFixture } from '../testing/create-cli-fixture';
import { describeDb } from '../testing/describe-db';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';
import type { ScopeProblem } from '../types/scope-problem.type';
import { assertScopeReady } from './assert-scope-ready';
import { checkScopeCatalog } from './check-scope-catalog';
import { textArrayLiteral } from './text-array-literal';

/**
 * `checkScopeCatalog` is the driver-independent front door of the same check as `assertScopeReady`:
 * - one implementation: on the fixed and on the broken fixture both answer the same problem list;
 * - driver independence: a node-postgres client whose type parsers return raw text for EVERY type
 *   (as another driver might) answers the same list as the default parsers;
 * - a session that is not one session (a pool in disguise) or that is inside the caller's transaction
 *   is "could not determine", and the caller's transaction is left alone;
 * - the ceiling and the signal stop the check: no further query, the session reported unusable.
 */
describeDb('checkScopeCatalog over any driver [PG_TEST_URL required]', () => {
  let fixture: CliFixture;
  const clients: Client[] = [];

  beforeAll(async () => {
    fixture = await createCliFixture();
  }, 60_000);
  afterAll(async () => {
    await Promise.all(clients.map((client) => client.end().catch(() => undefined)));
    await fixture?.drop();
  });

  const client = async (role: string, database: string, rawText = false): Promise<Client> => {
    const created = new Client({
      connectionString: fixture.url(role, database),
      ...(rawText ? { types: { getTypeParser: () => (value: string) => value } } : {}),
    });
    await created.connect();
    clients.push(created);
    return created;
  };
  const viaPool = async (
    role: string,
    database: string,
    scope: ProjectScope,
  ): Promise<readonly ScopeProblem[]> => {
    const pool = new Pool({ connectionString: fixture.url(role, database), max: 2 });
    try {
      await assertScopeReady(pool, scope);
      return [];
    } catch (error) {
      if (!(error instanceof ScopeNotReadyError)) {
        throw error;
      }
      return error.problems;
    } finally {
      await pool.end();
    }
  };

  it.each([
    ['fixed', 'fixedApp'],
    ['broken', 'brokenApp'],
  ] as const)(
    'the %s schema: assertScopeReady, checkScopeCatalog and raw-text type parsers give the same problems',
    async (which, role) => {
      const database = fixture.databases[which];
      const scope = fixture.scopes[which];
      const pooled = await viaPool(fixture.roles[role], database, scope);
      const typed = await checkScopeCatalog(await client(fixture.roles[role], database), scope);
      const raw = await checkScopeCatalog(await client(fixture.roles[role], database, true), scope);
      expect(typed.problems).toEqual(pooled);
      expect(raw.problems).toEqual(pooled);
      // The fixture is not degenerate: the fixed schema is ready, the broken one has many findings.
      expect(which === 'fixed' ? pooled.length === 0 : pooled.length > 20).toBe(true);
      expect(typed.sessionUnusable).toBe(false);
      expect(typed.checkedAs).toEqual({ currentUser: fixture.roles[role], sessionUser: fixture.roles[role] });
      expect(typed.serverVersionNum).toBeGreaterThanOrEqual(150000);
    },
  );

  it('the raw-text client really parses nothing: a boolean arrives as "t"', async () => {
    const raw = await client(fixture.roles.fixedApp, fixture.databases.fixed, true);
    expect((await raw.query('SELECT true AS b')).rows[0]?.b).toBe('t');
  });

  it('a pool in disguise (consecutive calls on different backends) is undetermined, and nothing else runs', async () => {
    const pair = [
      await client(fixture.roles.fixedApp, fixture.databases.fixed),
      await client(fixture.roles.fixedApp, fixture.databases.fixed),
    ];
    const sent: string[] = [];
    let next = 0;
    const alternating: ScopeCatalogSession = {
      query: (text, values) => {
        sent.push(text);
        next += 1;
        return (pair[next % 2] as Client).query(text, [...values]);
      },
    };
    const report = await checkScopeCatalog(alternating, fixture.scopes.fixed);
    expect(report.problems).toEqual([
      {
        code: SCOPE_PROBLEM.undetermined,
        table: null,
        detail: expect.stringMatching(
          /^session: the queries ran on different server sessions: pass one connection, not a pool .*singleConnection: true/,
        ),
      },
    ]);
    expect(sent).toHaveLength(2);
  });

  it('a session inside the caller transaction is undetermined; the caller transaction is not touched', async () => {
    const held = await client(fixture.roles.fixedApp, fixture.databases.fixed);
    await held.query('BEGIN');
    try {
      const before = (await held.query<{ at: string }>('SELECT now()::text AS at')).rows[0]?.at;
      const report = await checkScopeCatalog(held, fixture.scopes.fixed);
      expect(report.problems.map((problem) => [problem.code, problem.detail])).toEqual([
        [SCOPE_PROBLEM.undetermined, expect.stringContaining('the session is inside a transaction')],
      ]);
      expect((await held.query<{ at: string }>('SELECT now()::text AS at')).rows[0]?.at).toBe(before);
    } finally {
      await held.query('ROLLBACK');
    }
  });

  it('the ceiling: a session that never answers gives undetermined, an unusable session and no further query', async () => {
    let calls = 0;
    const hanging: ScopeCatalogSession = {
      query: () => {
        calls += 1;
        return new Promise(() => undefined);
      },
    };
    const report = await checkScopeCatalog(hanging, fixture.scopes.fixed, { timeoutMs: 50 });
    expect(report).toEqual({
      problems: [{ code: SCOPE_PROBLEM.undetermined, table: null, detail: 'check: did not fit into 50 ms' }],
      checkedAs: null,
      serverVersionNum: null,
      sessionUnusable: true,
    });
    expect(calls).toBe(1);
  });

  it('the signal: abort in the middle stops the check like the ceiling; an aborted signal sends no query', async () => {
    let calls = 0;
    const controller = new AbortController();
    const hanging: ScopeCatalogSession = {
      query: () => {
        calls += 1;
        controller.abort();
        return new Promise(() => undefined);
      },
    };
    const report = await checkScopeCatalog(hanging, fixture.scopes.fixed, { signal: controller.signal });
    expect([report.problems[0]?.detail, report.sessionUnusable]).toEqual([
      'check: interrupted (the signal was aborted)',
      true,
    ]);
    const before = calls;
    const again = await checkScopeCatalog(hanging, fixture.scopes.fixed, { signal: controller.signal });
    expect([again.problems[0]?.detail, again.sessionUnusable, calls]).toEqual([
      'check: interrupted before it started',
      false,
      before,
    ]);
  });

  it('a driver that returns something else than one text column is undetermined, not ready', async () => {
    const wrong: ScopeCatalogSession = { query: async () => ({ rows: [{ facts: [] }] }) };
    const report = await checkScopeCatalog(wrong, fixture.scopes.fixed);
    expect(report.problems).toEqual([
      {
        code: SCOPE_PROBLEM.undetermined,
        table: null,
        detail: 'session state: a catalog query did not return one row with the text column "facts"',
      },
    ]);
  });

  it('a reference session (a primary for a hot standby) gives the same answer as the session itself', async () => {
    const report = await checkScopeCatalog(
      await client(fixture.roles.brokenApp, fixture.databases.broken),
      fixture.scopes.broken,
      { referenceSession: await client(fixture.roles.brokenApp, fixture.databases.broken) },
    );
    const alone = await checkScopeCatalog(
      await client(fixture.roles.brokenApp, fixture.databases.broken),
      fixture.scopes.broken,
    );
    expect(report.problems).toEqual(alone.problems);
  });

  it('invalid arguments throw: the ceiling out of range, a session without query, a scope not from defineProjectScope', async () => {
    const session = await client(fixture.roles.fixedApp, fixture.databases.fixed);
    await expect(checkScopeCatalog(session, fixture.scopes.fixed, { timeoutMs: 0 })).rejects.toThrow(
      'timeoutMs',
    );
    await expect(checkScopeCatalog(session, fixture.scopes.fixed, { timeoutMs: 2 ** 31 })).rejects.toThrow(
      'timeoutMs',
    );
    await expect(checkScopeCatalog({} as ScopeCatalogSession, fixture.scopes.fixed)).rejects.toThrow(
      TypeError,
    );
    await expect(
      checkScopeCatalog(session, fixture.scopes.fixed, { referenceSession: {} as ScopeCatalogSession }),
    ).rejects.toThrow('referenceSession');
    await expect(checkScopeCatalog(session, { ...fixture.scopes.fixed })).rejects.toThrow(
      'defineProjectScope',
    );
    expect(
      (
        await checkScopeCatalog(
          session,
          defineProjectScope({
            ...fixture.scopes.fixed,
            tables: ['invoices', 'payments'],
            maintenanceRole: fixture.roles.fixedMaintenance,
          }),
        )
      ).problems,
    ).toEqual([]);
  });

  it('textArrayLiteral survives the server: quotes, backslashes, NULL, commas, braces, empty strings', async () => {
    const values = ['a"b', 'c\\d', 'NULL', 'x,y', '{z}', '', ' spaced '];
    const session = await client(fixture.roles.fixedApp, fixture.databases.fixed);
    const { rows } = await session.query<{ v: string[] }>('SELECT $1::text[] AS v', [
      textArrayLiteral(values),
    ]);
    expect(rows[0]?.v).toEqual(values);
    expect(
      (await session.query<{ v: string[] }>('SELECT $1::text[] AS v', [textArrayLiteral([])])).rows[0]?.v,
    ).toEqual([]);
  });
});
