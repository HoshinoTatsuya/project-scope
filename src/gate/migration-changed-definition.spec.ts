import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import type { MigrationScopeOptions } from '../types/migration-scope-options.type';
import type { ProjectScopeOptions } from '../types/project-scope-options.type';
import { migrationScopeViolations } from './migration-scope-violations';

const scopeOf = (over: Partial<ProjectScopeOptions> = {}) =>
  defineProjectScope({
    setting: 'app.project_id',
    column: 'project_id',
    columnType: 'uuid',
    tables: ['items'],
    ...over,
  });
const scope = scopeOf();
const table = (column: string, type: string): string =>
  `CREATE TABLE items (id int, ${column} ${type} NOT NULL, status text, PRIMARY KEY (${column}, id));\n`;
const judge = (
  over: ReturnType<typeof scopeOf>,
  options: MigrationScopeOptions,
  ...history: string[]
): readonly string[] =>
  migrationScopeViolations(
    over,
    history.map((sql, index) => ({ name: `000${index}.sql`, sql })),
    options,
  ).violations;

describe('a scope definition that changed: applied migrations cannot be edited', () => {
  const adoptedLater = { items: 'the policy of the older definition is replaced in 0001.sql' };

  it('integer became bigint, the policy is dropped and rebuilt', () => {
    const [before, now] = [scopeOf({ columnType: 'integer' }), scopeOf({ columnType: 'bigint' })];
    const change = `DROP POLICY ${now.policyName} ON items; ALTER TABLE items ALTER COLUMN project_id TYPE bigint;\n${scopePolicySql(now)}`;
    expect(
      judge(now, { adoptedLater }, table('project_id', 'integer') + scopePolicySql(before), change),
    ).toEqual([]);
  });

  it('the maintenance role was replaced by another one, its policy rebuilt under the same name', () => {
    const [before, now] = [scopeOf({ maintenanceRole: 'ops_old' }), scopeOf({ maintenanceRole: 'ops' })];
    const change = `ALTER POLICY ${now.maintenancePolicyName} ON items TO ops;`;
    expect(judge(now, {}, table('project_id', 'uuid') + scopePolicySql(before), change)).toEqual([]);
  });

  it('the scope column was renamed: the server keeps the policy on it', () => {
    const now = scopeOf({ column: 'org_id' });
    expect(
      judge(
        now,
        {},
        table('project_id', 'uuid') + scopePolicySql(scope),
        'ALTER TABLE items RENAME COLUMN project_id TO org_id;',
      ),
    ).toEqual([]);
  });
});

describe('texts and exits', () => {
  const base = table('project_id', 'uuid') + scopePolicySql(scope);

  it('an UPDATE or DELETE of another table that only reads the scope table does not "change zero rows"', () => {
    const [violation] = judge(
      scope,
      {},
      base,
      'CREATE TABLE files (id int); DELETE FROM files WHERE id NOT IN (SELECT id FROM items);',
    );
    expect(violation).toContain('files');
    expect(violation).not.toContain('changes zero rows');
  });

  it('a paired key with SET NULL that includes the scope column, refused at startup since 0.7.0', () => {
    const both = scopeOf({ tables: ['items', 'notes'] });
    const child =
      'CREATE TABLE notes (id int, project_id uuid, item_id int, FOREIGN KEY (project_id, item_id) REFERENCES items (project_id, id) ON DELETE SET NULL);';
    expect(judge(both, {}, base, child + scopePolicySql(both, { tables: ['notes'] }))).not.toEqual([]);
  });

  it('a definer with dynamic SQL that touches no scope table can be allowed with a reason', () => {
    const maker =
      "CREATE TABLE logs (d date) PARTITION BY RANGE (d); CREATE FUNCTION add_part(n text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN EXECUTE format('CREATE TABLE %I PARTITION OF logs DEFAULT', n); END $$;";
    expect(
      judge(
        scope,
        { notScoped: { add_part: 'creates partitions of logs, reads no scope data' } },
        base,
        maker,
      ),
    ).toEqual([]);
  });
});

describe('other ways to the rows of every scope', () => {
  const base = table('project_id', 'uuid') + scopePolicySql(scope);
  const judged = (sql: string): readonly string[] => judge(scope, {}, base, sql);

  it('membership in pg_read_all_data: pg_statistic holds the values of every scope', () => {
    expect(judged('GRANT pg_read_all_data TO app;')).not.toEqual([]);
  });
  it.each([
    "SELECT query_to_xml(q, true, false, '')",
    "SELECT table_to_xml(q::regclass, true, false, '')",
    "SELECT schema_to_xml('public', true, false, '')",
  ])('a SECURITY DEFINER body that reads what its argument names: %s', (body) => {
    expect(
      judged(`CREATE FUNCTION f(q text) RETURNS xml LANGUAGE sql SECURITY DEFINER AS $$ ${body} $$;`),
    ).not.toEqual([]);
  });
  it('a second unnamed key over the same column does not replace the first one', () => {
    expect(
      judged(
        'CREATE TABLE archive (id uuid PRIMARY KEY); CREATE TABLE c (item_id uuid REFERENCES items (id)); ALTER TABLE c ADD FOREIGN KEY (item_id) REFERENCES archive (id);',
      ),
    ).not.toEqual([]);
  });
});
