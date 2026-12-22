import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import { describeDb } from '../testing/describe-db';
import { problemsOf } from '../testing/problems-of';
import { createScopeTestDatabase } from '../testing/scope-test-database';
import type { ScopeTestDatabase } from '../testing/scope-test-database.type';
import { assertScopeReady } from './assert-scope-ready';

/** What a refusal advises works as written, and a routine restart of a correct database is not refused. */
describeDb('assertScopeReady: following the refusal [PG_TEST_URL required]', () => {
  let database: ScopeTestDatabase;
  beforeAll(async () => {
    database = await createScopeTestDatabase();
  });
  afterEach(async () => {
    await database.admin.query('DROP TABLE IF EXISTS docs CASCADE');
  });
  afterAll(async () => {
    await database?.drop();
  });
  const plain = {
    setting: 'app.project_id',
    column: 'project_id',
    columnType: SCOPE_COLUMN_TYPE.uuid,
    tables: ['docs'],
  };

  it('maintenanceRole added to a protected table: the SQL the refusal names repairs it', async () => {
    const now = defineProjectScope({ ...plain, maintenanceRole: database.roles.maintenance });
    await database.app.query(
      `CREATE TABLE docs (id int, project_id uuid NOT NULL); ${scopePolicySql(defineProjectScope(plain))}`,
    );
    expect(await problemsOf(database.app, now)).toEqual([[SCOPE_PROBLEM.policyMissing, 'docs']]);
    // The whole SQL again would fail: the scope policy exists.
    await expect(database.app.query(scopePolicySql(now))).rejects.toMatchObject({ code: '42710' });
    await expect(assertScopeReady(database.app, now)).rejects.toThrow(
      "scopePolicySql(scope, { policies: 'maintenance' })",
    );
    await database.app.query(scopePolicySql(now, { policies: 'maintenance' }));
    expect(await problemsOf(database.app, now)).toBe('ready');
  });

  it('a new partition that no role of the session may touch directly does not stop the start', async () => {
    const scope = defineProjectScope(plain);
    await database.admin.query(`
      CREATE TABLE docs (id int, project_id uuid NOT NULL) PARTITION BY RANGE (id);
      ${scopePolicySql(scope)}
      GRANT SELECT, INSERT, UPDATE, DELETE ON docs TO ${database.roles.app};
    `);
    expect(await problemsOf(database.app, scope)).toBe('ready');
    // What a partition maintenance job does every month; the application role gets no privilege on it.
    await database.admin.query('CREATE TABLE docs_new PARTITION OF docs FOR VALUES FROM (0) TO (100)');
    await expect(database.app.query('SELECT * FROM docs_new')).rejects.toMatchObject({ code: '42501' });
    expect(await problemsOf(database.app, scope)).toBe('ready');
  });
});
