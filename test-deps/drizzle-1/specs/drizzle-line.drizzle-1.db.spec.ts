import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { drizzle, NodePgTransaction } from 'drizzle-orm/node-postgres';
import { npmVersion } from 'drizzle-orm/version';

import { SCOPE_COLUMN_TYPE } from '../../../src/constants/scope-column-type.constant';
import { withScope } from '../../../src/context/with-scope';
import { defineProjectScope } from '../../../src/scope/define-project-scope';
import { createScopeTables } from '../../../src/testing/create-scope-tables';
import { describeDb } from '../../../src/testing/describe-db';
import { DRIZZLE_LINE } from '../../../src/testing/drizzle-line';
import { PROJECT } from '../../../src/testing/project.constant';
import { createScopeTestDatabase } from '../../../src/testing/scope-test-database';
import type { ScopeTestDatabase } from '../../../src/testing/scope-test-database.type';

/**
 * The 1.0 run really loads drizzle-orm 1.0: the version of test-deps/drizzle-1, not the root
 * 0.45 (a mapping that silently fell back to the root copy would make the second run a repeat
 * of the first). The 0.45 counterpart is src/drizzle-line.drizzle-045.spec.ts.
 */
it('drizzle-orm of this run is the one test-deps/drizzle-1 declares', () => {
  const declared = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
    devDependencies: Record<string, string>;
  };
  expect(npmVersion).toBe(declared.devDependencies['drizzle-orm']);
  expect(DRIZZLE_LINE).toBe('1');
});

/**
 * withScope builds its transaction through @hoshinotatsuya/pg-runtime, a package from
 * node_modules with its own `drizzle-orm` import: the transaction it hands to the work is a
 * drizzle-orm 1.0 transaction (the class of THIS copy), and the database is the pool it was given,
 * which is what `drizzle({ client: pool })` guarantees in 1.0 (`drizzle(pool)` builds a new pool).
 */
describeDb('withScope on drizzle-orm 1.0 [PG_TEST_URL required]', () => {
  let database: ScopeTestDatabase;
  const scope = defineProjectScope({
    setting: 'app.project_id',
    column: 'project_id',
    columnType: SCOPE_COLUMN_TYPE.uuid,
    tables: ['items', 'notes'],
  });

  beforeAll(async () => {
    database = await createScopeTestDatabase();
    await createScopeTables(database, scope);
  });
  afterAll(async () => {
    await database?.drop();
  });

  it('the transaction is a drizzle-orm 1.0 transaction over the given pool, and RLS sees one project', async () => {
    const db = drizzle({ client: database.app });
    expect(db.$client).toBe(database.app);
    const seen = await withScope(db, scope, PROJECT.a, async (tx, client) => {
      const { rows } = await client.query<{ body: string }>('SELECT body FROM items ORDER BY body');
      return { isTransaction: tx instanceof NodePgTransaction, bodies: rows.map((row) => row.body) };
    });
    expect(seen).toEqual({ isTransaction: true, bodies: ['a.1', 'a.2'] });
  });
});
