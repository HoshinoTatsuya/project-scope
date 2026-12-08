import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import { withScope } from '../context/with-scope';
import { defineProjectScope } from '../scope/define-project-scope';
import { createScopeTables } from '../testing/create-scope-tables';
import { problemsOf } from '../testing/problems-of';
import { PROJECT } from '../testing/project.constant';
import { rejectionOf } from '../testing/rejection-of';
import { createScopeTestDatabase } from '../testing/scope-test-database';
import type { ScopeTestDatabase } from '../testing/scope-test-database.type';
import type { ProjectScope } from '../types/project-scope.type';
import { checkScopeCatalog } from './check-scope-catalog';

const REPLICA_URL = process.env.PG_REPLICA_URL;
const describeReplica = REPLICA_URL ? describe : describe.skip;

/**
 * A hot standby in recovery does not write at all: the policy reference cannot be
 * built there, and the check is an `undetermined` refusal, not "ready". With the reference from
 * the primary (`canonicalFrom`) the replica is checked entirely. A scope work on the
 * replica reads only its own scope.
 */
describeReplica('assertScopeReady and withScope on a hot standby [PG_REPLICA_URL required]', () => {
  let database: ScopeTestDatabase;
  let scope: ProjectScope;
  let replicaApp: Pool;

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
    const url = (base: string): string => {
      const target = new URL(base);
      const app = new URL(database.urls.app);
      target.pathname = app.pathname;
      target.username = app.username;
      target.password = app.password;
      return target.toString();
    };
    replicaApp = new Pool({ connectionString: url(REPLICA_URL as string), max: 2 });
    // The replica catches up with the primary: we wait for the rows of the scope tables.
    const replicaAdmin = new URL(REPLICA_URL as string);
    replicaAdmin.pathname = new URL(database.urls.app).pathname;
    const watcher = new Pool({ connectionString: replicaAdmin.toString(), max: 1 });
    try {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const seen = await watcher
          .query<{ n: number }>('SELECT count(*)::int AS n FROM items')
          .then((result) => result.rows[0]?.n ?? 0)
          .catch(() => 0);
        if (seen === 3) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const { rows } = await watcher.query<{ recovery: boolean }>('SELECT pg_is_in_recovery() AS recovery');
      expect(rows[0]?.recovery).toBe(true);
    } finally {
      await watcher.end();
    }
  });
  afterAll(async () => {
    await replicaApp?.end();
    await database?.drop();
  });

  it('the reference cannot be built on the replica — undetermined; with canonicalFrom of the primary — ready', async () => {
    expect(await problemsOf(replicaApp, scope)).toEqual([[SCOPE_PROBLEM.undetermined, null]]);
    expect(await problemsOf(replicaApp, scope, { canonicalFrom: database.app })).toBe('ready');
  });

  it('checkScopeCatalog on the replica: undetermined alone; with a reference session on the primary — ready', async () => {
    const replica = await replicaApp.connect();
    const primary = await database.app.connect();
    try {
      const alone = await checkScopeCatalog(replica, scope);
      expect(alone.problems.map((problem) => [problem.code, problem.table])).toEqual([
        [SCOPE_PROBLEM.undetermined, null],
      ]);
      expect(alone.problems[0]?.detail).toContain('referenceSession');
      const referenced = await checkScopeCatalog(replica, scope, { referenceSession: primary });
      expect([referenced.problems, referenced.sessionUnusable]).toEqual([[], false]);
    } finally {
      replica.release();
      primary.release();
    }
  });

  it('withScope on the replica reads only its own scope, a write is a server refusal', async () => {
    const db = drizzle({ client: replicaApp });
    const rows = await withScope(db, scope, PROJECT.a, async (_tx, client) =>
      (await client.query<{ body: string }>('SELECT body FROM items ORDER BY body')).rows.map(
        (row) => row.body,
      ),
    );
    expect(rows).toEqual(['a.1', 'a.2']);
    const write = await rejectionOf(
      withScope(db, scope, PROJECT.a, (_tx, client) =>
        client.query("INSERT INTO items (project_id, body) VALUES ($1, 'x')", [PROJECT.a]),
      ),
    );
    expect((write as { code?: string }).code).toBe('25006');
  });
});
