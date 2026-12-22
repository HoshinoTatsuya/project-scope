import { Pool } from 'pg';

import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import { createScopeTables } from '../testing/create-scope-tables';
import { problemsOf } from '../testing/problems-of';
import { createScopeTestDatabase } from '../testing/scope-test-database';
import type { ScopeTestDatabase } from '../testing/scope-test-database.type';
import { checkScopeCatalog } from './check-scope-catalog';

const POOLER_URL = process.env.PG_POOLER_URL;
const describePooler = POOLER_URL ? describe : describe.skip;

/**
 * PgBouncer in transaction mode with several server connections and other traffic (PG_POOLER_POOL_SIZE=4): the
 * statements of the check land on different backends. With one server connection this cannot be seen.
 */
describePooler(
  'the startup check while the pooler moves it between backends [PG_POOLER_URL required]',
  () => {
    let database: ScopeTestDatabase;
    let pool: Pool;
    let traffic: Promise<void>[] = [];
    let busy = true;
    const scope = defineProjectScope({
      setting: 'app.project_id',
      column: 'project_id',
      columnType: SCOPE_COLUMN_TYPE.uuid,
      tables: ['items', 'notes'],
    });

    beforeAll(async () => {
      database = await createScopeTestDatabase();
      await createScopeTables(database, scope, scopePolicySql(scope));
      const target = new URL(POOLER_URL as string);
      const app = new URL(database.urls.app);
      target.pathname = app.pathname;
      target.username = app.username;
      target.password = app.password;
      pool = new Pool({ connectionString: target.toString(), max: 6 });
      traffic = Array.from({ length: 3 }, async () => {
        while (busy) {
          await pool.query('SELECT pg_sleep(0.003)');
        }
      });
    });
    afterAll(async () => {
      busy = false;
      await Promise.all(traffic);
      await pool?.end();
      await database?.drop();
    });

    it('one client connection is served by several backends, and the check still answers', async () => {
      const client = await pool.connect();
      try {
        const seen = new Set<number>();
        for (let index = 0; index < 200 && seen.size < 2; index += 1) {
          const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
          seen.add(rows[0]?.pid ?? -1);
        }
        expect(seen.size).toBeGreaterThan(1);
        for (let index = 0; index < 5; index += 1) {
          expect((await checkScopeCatalog(client, scope, { singleConnection: true })).problems).toEqual([]);
          expect(await problemsOf(pool, scope)).toBe('ready');
        }
        // Without the option the session is taken for a pool: "could not determine", never "ready" by luck.
        const answers = new Set<string>();
        for (let index = 0; index < 20 && !answers.has('undetermined'); index += 1) {
          const { problems } = await checkScopeCatalog(client, scope);
          for (const { code } of problems) {
            answers.add(code);
          }
        }
        expect([...answers]).toEqual(['undetermined']);
      } finally {
        client.release();
      }
    });
  },
);
