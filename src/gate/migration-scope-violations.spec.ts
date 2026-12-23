import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { defineProjectScope } from '../scope/define-project-scope';
import { scopePredicateSql } from '../scope/scope-predicate-sql';
import type { MigrationScopeOptions } from '../types/migration-scope-options.type';
import type { ProjectScope } from '../types/project-scope.type';
import { migrationScopeViolations } from './migration-scope-violations';

const scopeOf = (tables: string[]): ProjectScope =>
  defineProjectScope({
    setting: 'app.project_id',
    column: 'project_id',
    columnType: SCOPE_COLUMN_TYPE.uuid,
    tables,
  });

const SCOPE = scopeOf(['items']);
const PROTECT = scopePolicySql(SCOPE);
const CREATE_ITEMS =
  'CREATE TABLE "items" ("id" serial PRIMARY KEY, "project_id" uuid NOT NULL, "body" text);';
const CREATE_PLAIN = 'CREATE TABLE "plain" ("id" serial PRIMARY KEY, "body" text);';
const REASON = 'the table was created before the switch to scope isolation';

const check = (files: string[], options: MigrationScopeOptions = {}, scope: ProjectScope = SCOPE) =>
  migrationScopeViolations(
    scope,
    files.map((sql, index) => ({ name: `000${index}_m.sql`, sql })),
    options,
  );

/** How drizzle-kit writes pgPolicy + enableRLS: without FORCE, `TO public`. */
const drizzleKitStyle = (scope: ProjectScope, table: string): string =>
  `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint\n` +
  `CREATE POLICY "${scope.policyName}" ON "${table}" AS PERMISSIVE FOR ALL TO public USING (${scopePredicateSql(scope)}) WITH CHECK (${scopePredicateSql(scope)});`;

describe('migrationScopeViolations', () => {
  it('a scope table protected by the same migration is clean; the sample is not empty', () => {
    expect(check([`${CREATE_ITEMS}\n${PROTECT}`, CREATE_PLAIN])).toEqual({
      violations: [],
      scopedTables: ['items'],
      usedNotScoped: [],
    });
  });

  it('CREATE TABLE with the scope column without RLS is a violation in the migration where the table is created', () => {
    expect(check([CREATE_ITEMS, PROTECT]).violations).toEqual([
      '0000_m.sql: items gets the column project_id, but the migration does not enable ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, policy scope_app_project_id',
    ]);
  });

  it('adoptedLater: protection in a later migration is allowed with a reason; an extra and a short entry are a violation', () => {
    expect(check([CREATE_ITEMS, PROTECT], { adoptedLater: { items: REASON } }).violations).toEqual([]);
    expect(check([`${CREATE_ITEMS}\n${PROTECT}`], { adoptedLater: { items: REASON } }).violations).toEqual([
      'adoptedLater.items: not needed — remove the entry',
    ]);
    expect(check([CREATE_ITEMS, PROTECT], { adoptedLater: { items: 'legacy' } }).violations).toEqual([
      'allowance items: the reason is shorter than 20 characters — explain why',
    ]);
    // An allowance does not cancel the requirement at the end of the history.
    expect(check([CREATE_ITEMS], { adoptedLater: { items: REASON } }).violations).toEqual([
      'items is in the scope list, but by the end of the migrations the protection is not complete',
    ]);
  });

  it('the drizzle-kit form without FORCE is a violation; a commented out FORCE does not count', () => {
    expect(check([`${CREATE_ITEMS}\n${drizzleKitStyle(SCOPE, 'items')}`]).violations).toEqual([
      '0000_m.sql: items gets the column project_id, but the migration does not enable FORCE ROW LEVEL SECURITY',
      'items is in the scope list, but by the end of the migrations the protection is not complete',
    ]);
    const commented = `${CREATE_ITEMS}\n${drizzleKitStyle(SCOPE, 'items')}\n-- ALTER TABLE "items" FORCE ROW LEVEL SECURITY;\n/* ALTER TABLE items FORCE ROW LEVEL SECURITY; */`;
    expect(check([commented]).violations).toHaveLength(2);
    const fixed = `${CREATE_ITEMS}\n${drizzleKitStyle(SCOPE, 'items')}\nALTER TABLE "public"."items" FORCE ROW LEVEL SECURITY;`;
    expect(check([fixed]).violations).toEqual([]);
  });

  it.each([
    [
      'DISABLE ROW LEVEL SECURITY',
      'ALTER TABLE items DISABLE ROW LEVEL SECURITY;',
      'ENABLE ROW LEVEL SECURITY',
    ],
    ['NO FORCE', 'ALTER TABLE ONLY "items" NO FORCE ROW LEVEL SECURITY;', 'FORCE ROW LEVEL SECURITY'],
    [
      'DROP POLICY',
      'DROP POLICY IF EXISTS "scope_app_project_id" ON "items";',
      'policy scope_app_project_id',
    ],
  ])('removing the protection later (%s) is a violation', (_label, sql, missing) => {
    expect(check([`${CREATE_ITEMS}\n${PROTECT}`, sql]).violations).toEqual([
      `0001_m.sql: items — the scope protection is removed: no ${missing}`,
      'items is in the scope list, but by the end of the migrations the protection is not complete',
    ]);
  });

  it('recreating the policy in one migration is clean', () => {
    const recreate = `DROP POLICY "scope_app_project_id" ON "items";\n${PROTECT.split('--> statement-breakpoint')[2]}`;
    expect(check([`${CREATE_ITEMS}\n${PROTECT}`, recreate]).violations).toEqual([]);
  });

  it.each([
    [
      'passes with an empty context',
      `USING (current_setting('app.project_id', true) IS NULL OR ${scopePredicateSql(SCOPE)}) WITH CHECK (${scopePredicateSql(SCOPE)})`,
      'the expression is not the one the package builds (USING and WITH CHECK)',
    ],
    [
      'without WITH CHECK',
      `USING (${scopePredicateSql(SCOPE)})`,
      'the expression is not the one the package builds (USING and WITH CHECK)',
    ],
    [
      'RESTRICTIVE',
      `AS RESTRICTIVE USING (${scopePredicateSql(SCOPE)}) WITH CHECK (${scopePredicateSql(SCOPE)})`,
      'RESTRICTIVE',
    ],
    [
      'only SELECT',
      `FOR SELECT USING (${scopePredicateSql(SCOPE)}) WITH CHECK (${scopePredicateSql(SCOPE)})`,
      'FOR SELECT',
    ],
    [
      'for one role',
      `TO app_user USING (${scopePredicateSql(SCOPE)}) WITH CHECK (${scopePredicateSql(SCOPE)})`,
      'TO app_user',
    ],
  ])('the scope policy is not the right one (%s) — a violation', (_label, clause, problem) => {
    const sql = `${CREATE_ITEMS} ALTER TABLE items ENABLE ROW LEVEL SECURITY; ALTER TABLE items FORCE ROW LEVEL SECURITY;
      CREATE POLICY scope_app_project_id ON items ${clause};`;
    expect(check([sql]).violations).toEqual([
      `0000_m.sql: items gets the column project_id, but the migration does not enable policy scope_app_project_id of the right form (${problem})`,
      'items is in the scope list, but by the end of the migrations the protection is not complete',
      `0000_m.sql: the policy scope_app_project_id on items is not the right one: ${problem}; replace it by the output of scopePolicySql`,
    ]);
  });

  it('ALTER POLICY of the scope policy into a foreign form is a violation', () => {
    expect(
      check([`${CREATE_ITEMS}\n${PROTECT}`, 'ALTER POLICY scope_app_project_id ON items USING (true);'])
        .violations,
    ).toEqual([
      '0001_m.sql: items — the scope protection is removed: no policy scope_app_project_id of the right form (the expression is not the one the package builds (USING and WITH CHECK))',
      'items is in the scope list, but by the end of the migrations the protection is not complete',
      '0001_m.sql: the policy scope_app_project_id on items after ALTER POLICY is not the right one: the expression is not the one the package builds (USING and WITH CHECK); replace it by the output of scopePolicySql',
    ]);
  });

  it('ADD COLUMN of the scope column to an existing table — that migration must enable the protection; the table is in the list', () => {
    const scope = scopeOf(['items', 'plain']);
    expect(
      check(
        [
          `${CREATE_ITEMS}\n${scopePolicySql(scope, { tables: ['items'] })}`,
          CREATE_PLAIN,
          'ALTER TABLE plain ADD COLUMN project_id uuid;',
        ],
        {},
        scope,
      ).violations,
    ).toEqual([
      '0002_m.sql: plain gets the column project_id, but the migration does not enable ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, policy scope_app_project_id',
      'plain is in the scope list, but by the end of the migrations the protection is not complete',
    ]);
    expect(
      check([`${CREATE_ITEMS}\n${PROTECT}`, CREATE_PLAIN, 'ALTER TABLE plain ADD project_id uuid;'])
        .violations,
    ).toContain(
      'plain: the column project_id exists, but the table is not in the scope list; add it, or, for a table that is read before the scope is known (memberships of a user), name the column otherwise',
    );
  });

  it('a table with the scope column outside the list and a listed table that is not in the migrations are violations', () => {
    const extra = 'CREATE TABLE IF NOT EXISTS audit.events (id int, "project_id" uuid);';
    expect(check([`${CREATE_ITEMS}\n${PROTECT}`, extra]).violations).toEqual([
      '0001_m.sql: audit.events gets the column project_id, but the migration does not enable ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, policy scope_app_project_id',
      'audit.events: the column project_id exists, but the table is not in the scope list; add it, or, for a table that is read before the scope is known (memberships of a user), name the column otherwise',
    ]);
    expect(check([CREATE_PLAIN]).violations).toEqual([
      'items is in the scope list, but the migrations do not create it',
    ]);
    expect(check([`${CREATE_ITEMS}\n${PROTECT}`, 'DROP TABLE plain, items;']).violations).toEqual([
      'items is in the scope list, but the migrations do not create it',
    ]);
  });

  it('the scope column in quotes, next to constraints, in another case is recognised', () => {
    const sql =
      'create table Items (CONSTRAINT pk PRIMARY KEY (id), id int, "body" text, PROJECT_ID uuid, CHECK (id > 0));';
    expect(check([sql]).violations[0]).toBe(
      '0000_m.sql: items gets the column project_id, but the migration does not enable ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, policy scope_app_project_id',
    );
    // "Project_Id" in quotes is another column (the case is preserved).
    expect(check(['CREATE TABLE items (id int, "Project_Id" uuid);']).violations).toEqual([
      'items is in the scope list, but it has no column project_id',
    ]);
  });

  it('CREATE TABLE AS / LIKE is not parsed: outside the list without notScoped it is a violation; notScoped and the list are not', () => {
    const copy = 'CREATE TABLE report AS SELECT * FROM items;';
    const run = { dataMigrations: { '0001_m.sql': 'runs under the owner with BYPASSRLS' } };
    expect(check([`${CREATE_ITEMS}\n${PROTECT}`, copy], run).violations).toEqual([
      '0001_m.sql: CREATE TABLE report is not parsed (AS, LIKE, OF) — whether it has the column project_id cannot be determined; add the table to the scope list or to notScoped with a reason',
    ]);
    expect(
      check([`${CREATE_ITEMS}\n${PROTECT}`, copy], {
        ...run,
        notScoped: { report: 'an aggregate without project rows inside' },
      }).violations,
    ).toEqual([]);
    const like = scopeOf(['items', 'items_copy']);
    expect(
      check(
        [
          `${CREATE_ITEMS}\n${scopePolicySql(like, { tables: ['items'] })}`,
          `CREATE TABLE items_copy (LIKE items INCLUDING ALL);\n${scopePolicySql(like, { tables: ['items_copy'] })}`,
        ],
        {},
        like,
      ).violations,
    ).toEqual([]);
    expect(
      check([`${CREATE_ITEMS}\n${PROTECT}`], {
        notScoped: { report: 'an aggregate without project rows inside' },
      }).violations,
    ).toEqual(['notScoped.report: not needed — remove the entry']);
  });

  it('a partition and a child of a scope table must be protected, but they are not added to the list', () => {
    const partitioned = `CREATE TABLE items (id int, project_id uuid NOT NULL) PARTITION BY HASH (project_id);\n${PROTECT}`;
    expect(
      check([
        partitioned,
        'CREATE TABLE items_p0 PARTITION OF items FOR VALUES WITH (MODULUS 2, REMAINDER 0);',
      ]).violations,
    ).toEqual([
      '0001_m.sql: items_p0 gets the column project_id, but the migration does not enable ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, policy scope_app_project_id',
    ]);
    expect(
      check([
        partitioned,
        `CREATE TABLE items_p0 PARTITION OF items FOR VALUES WITH (MODULUS 2, REMAINDER 0);\n${scopePolicySql(SCOPE, { tables: ['items_p0'] })}`,
      ]).violations,
    ).toEqual([]);
    expect(
      check([
        partitioned,
        'CREATE TABLE loose (id int, project_id uuid NOT NULL);',
        'ALTER TABLE items ATTACH PARTITION loose FOR VALUES WITH (MODULUS 2, REMAINDER 1);',
      ]).violations,
    ).toEqual([
      '0001_m.sql: loose gets the column project_id, but the migration does not enable ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, policy scope_app_project_id',
    ]);
    expect(
      check([`${CREATE_ITEMS}\n${PROTECT}`, 'CREATE TABLE child (extra int) INHERITS (items);']).violations,
    ).toEqual([
      '0001_m.sql: child gets the column project_id, but the migration does not enable ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, policy scope_app_project_id',
      'child: the column project_id exists, but the table is not in the scope list; add it, or, for a table that is read before the scope is known (memberships of a user), name the column otherwise',
    ]);
  });

  it('partitions on RENAME, SET SCHEMA, DETACH PARTITION and DROP of the parent: the link to the parent follows the table', () => {
    const partitioned = (scope: ProjectScope, parent = 'items'): string =>
      `CREATE TABLE ${parent} (id int, project_id uuid NOT NULL) PARTITION BY HASH (project_id);\n` +
      `${scopePolicySql(scope, { tables: [parent] })}\n` +
      `CREATE TABLE items_p0 PARTITION OF ${parent} FOR VALUES WITH (MODULUS 2, REMAINDER 0);\n` +
      scopePolicySql(scope, { tables: ['items_p0'] });
    // A renamed partition is still a partition of a listed table.
    expect(check([partitioned(SCOPE), 'ALTER TABLE items_p0 RENAME TO items_part0;']).violations).toEqual([]);
    // A partition moved into another schema too.
    expect(check([partitioned(SCOPE), 'ALTER TABLE items_p0 SET SCHEMA archive;']).violations).toEqual([]);
    // The parent is renamed (the list knows the new name) — the partition follows it.
    const goods = scopeOf(['goods']);
    expect(check([partitioned(goods), 'ALTER TABLE items RENAME TO goods;'], {}, goods).violations).toEqual(
      [],
    );
    // A detached partition with the scope column is a standalone table outside the list.
    expect(check([partitioned(SCOPE), 'ALTER TABLE items DETACH PARTITION items_p0;']).violations).toEqual([
      'items_p0: the column project_id exists, but the table is not in the scope list; add it, or, for a table that is read before the scope is known (memberships of a user), name the column otherwise',
    ]);
    expect(
      check([partitioned(SCOPE), 'ALTER TABLE items DETACH PARTITION items_p0 CONCURRENTLY;']).violations,
    ).toEqual([
      'items_p0: the column project_id exists, but the table is not in the scope list; add it, or, for a table that is read before the scope is known (memberships of a user), name the column otherwise',
    ]);
    // A twin: a detached and dropped one has nothing to judge.
    expect(
      check([partitioned(SCOPE), 'ALTER TABLE items DETACH PARTITION items_p0;\nDROP TABLE items_p0;'])
        .violations,
    ).toEqual([]);
    // A view renamed through ALTER TABLE (the server accepts this) is judged under the new name.
    const view = (fix: string): readonly string[] =>
      check([
        `${CREATE_ITEMS}\n${PROTECT}`,
        'CREATE VIEW items_v AS SELECT * FROM items;',
        'ALTER TABLE items_v RENAME TO items_view;',
        fix,
      ]).violations;
    expect(view('ALTER VIEW items_view SET (security_invoker = true);')).toEqual([]);
    expect(view('SELECT 1;')).toEqual([
      '0001_m.sql: the view items_view over scope data without security_invoker = true — the policies are applied to its owner',
    ]);
    // A dropped parent takes the partitions with it (the server drops them together with it).
    const keep = scopeOf(['keep']);
    expect(
      check(
        [
          `CREATE TABLE keep (id int, project_id uuid NOT NULL);\n${scopePolicySql(keep, { tables: ['keep'] })}`,
          partitioned(keep),
          'DROP TABLE items;',
        ],
        {},
        keep,
      ).violations,
    ).toEqual([]);
  });

  it('renaming a table carries its protection over; the list must know the new name', () => {
    const renamed = scopeOf(['goods']);
    expect(
      check(
        [
          `${CREATE_ITEMS}\n${scopePolicySql(renamed, { tables: ['items'] })}`,
          'ALTER TABLE items RENAME TO goods;',
        ],
        {},
        renamed,
      ).violations,
    ).toEqual([]);
    expect(check([`${CREATE_ITEMS}\n${PROTECT}`, 'ALTER TABLE items RENAME TO goods;']).violations).toEqual([
      'items is in the scope list, but the migrations do not create it',
      'goods: the column project_id exists, but the table is not in the scope list; add it, or, for a table that is read before the scope is known (memberships of a user), name the column otherwise',
    ]);
  });

  it('a migration file with a BOM at the start (as Windows editors save it): the first statement is judged, not lost', () => {
    expect(
      check([
        '\ufeffCREATE TABLE notes (id int, project_id uuid NOT NULL);',
        `\ufeff${CREATE_ITEMS}\n${PROTECT}`,
      ]).violations,
    ).toEqual([
      '0000_m.sql: notes gets the column project_id, but the migration does not enable ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY, policy scope_app_project_id',
      'notes: the column project_id exists, but the table is not in the scope list; add it, or, for a table that is read before the scope is known (memberships of a user), name the column otherwise',
    ]);
  });

  it('a data change of a forced scope table needs a dataMigrations entry: under the policies without a context it touches zero rows silently', () => {
    const created = `${CREATE_ITEMS}\n${PROTECT}\n${CREATE_PLAIN}`;
    const tail =
      'run by a role subject to the policies and without a scope context it changes zero rows and reports no error; ' +
      'run it under a role that bypasses RLS or with the context of each scope, check the row counts, and add the file to dataMigrations with a reason';
    expect(check([created, "UPDATE items SET body = 'x' WHERE body IS NULL;"]).violations).toEqual([
      `0001_m.sql: UPDATE on items after FORCE ROW LEVEL SECURITY — ${tail}`,
    ]);
    expect(check([created, 'DELETE FROM "public"."items" WHERE body IS NULL;']).violations).toEqual([
      `0001_m.sql: DELETE on items after FORCE ROW LEVEL SECURITY — ${tail}`,
    ]);
    expect(
      check([created, 'MERGE INTO items USING plain ON items.id = plain.id WHEN MATCHED THEN DELETE;'])
        .violations,
    ).toHaveLength(1);
    expect(
      check([created, 'WITH gone AS (DELETE FROM items RETURNING id) SELECT count(*) FROM gone;']).violations,
    ).toHaveLength(1);
    // A statement that reads a scope table only in a subquery is judged too.
    expect(
      check([created, 'UPDATE plain SET body = (SELECT max(body) FROM items);']).violations,
    ).toHaveLength(1);
    expect(check([created, 'INSERT INTO plain (id, body) SELECT id, body FROM items;']).violations).toEqual([
      `0001_m.sql: INSERT reads items after FORCE ROW LEVEL SECURITY — ${tail.replace('it changes', 'it reads')}`,
    ]);
    // An INSERT that only writes the scope table fails loudly without a context (42501): not judged.
    expect(
      check([
        created,
        "INSERT INTO items (project_id, body) VALUES ('11111111-1111-4111-8111-111111111111', 'seed');",
        'INSERT INTO "items" AS i SELECT * FROM plain;',
        'UPDATE plain SET body = NULL;',
        "-- UPDATE items SET body = 'x';\nSELECT 1;",
      ]).violations,
    ).toEqual([]);
    // Before FORCE (in the migration that creates the table, before the protection) the owner is not subject to RLS.
    expect(check([`${CREATE_ITEMS}\nUPDATE items SET body = 'x';\n${PROTECT}`]).violations).toEqual([]);
    // The allowance: a reason; an unneeded or a short entry is a violation.
    const update = "UPDATE items SET body = 'x';";
    expect(check([created, update], { dataMigrations: { '0001_m.sql': REASON } }).violations).toEqual([]);
    expect(check([created], { dataMigrations: { '0001_m.sql': REASON } }).violations).toEqual([
      'dataMigrations.0001_m.sql: not needed — remove the entry',
    ]);
    expect(check([created, update], { dataMigrations: { '0001_m.sql': 'bypassrls' } }).violations).toEqual([
      'allowance 0001_m.sql: the reason is shorter than 20 characters — explain why',
    ]);
  });

  describe('a foreign key the server checks after FORCE', () => {
    const DOCS = 'CREATE TABLE docs (id int, project_id uuid NOT NULL, PRIMARY KEY (project_id, id));';
    const scope = scopeOf(['items', 'docs']);
    const created = `${CREATE_ITEMS}\nALTER TABLE items ADD COLUMN doc_id int;\n${DOCS}\n${CREATE_PLAIN}\n${scopePolicySql(scope)}`;
    const key = 'ADD CONSTRAINT doc_fk FOREIGN KEY (project_id, doc_id) REFERENCES docs (project_id, id)';
    const refusal = (what: string, on = 'items', forced = on): string =>
      `0001_m.sql: foreign key ${what} on ${on} is checked after FORCE ROW LEVEL SECURITY on ${forced} — run by a role subject to the policies and without a scope context the server sees no rows there, and marks the key valid even when rows violate it; ` +
      'run the statement between NO FORCE and FORCE ROW LEVEL SECURITY on both tables of the key and their partitions, as separate statements of one transaction, or run the file under a role that bypasses RLS and add it to dataMigrations with a reason';
    const violations = (sql: string, options: MigrationScopeOptions = {}, first = created) =>
      check([first, sql], options, scope).violations;

    it.each([
      ['a table constraint', `ALTER TABLE items ${key};`, 'doc_fk'],
      [
        'a key without a name',
        `ALTER TABLE items ${key.replace('CONSTRAINT doc_fk ', '')};`,
        '(project_id, doc_id)',
      ],
      [
        'a key to a table outside the scope',
        'ALTER TABLE items ADD CONSTRAINT p FOREIGN KEY (doc_id) REFERENCES plain;',
        'p',
      ],
      [
        'a new column with a default',
        'ALTER TABLE items ADD COLUMN plain_id int DEFAULT 1 REFERENCES plain (id);',
        '(plain_id)',
      ],
      [
        'VALIDATE after NOT VALID',
        `ALTER TABLE items ${key} NOT VALID; ALTER TABLE items VALIDATE CONSTRAINT doc_fk;`,
        'doc_fk',
      ],
      [
        'ENFORCED after NOT ENFORCED',
        `ALTER TABLE items ${key} NOT ENFORCED; ALTER TABLE items ALTER CONSTRAINT doc_fk ENFORCED;`,
        'doc_fk',
      ],
      [
        'FORCE put back in the same statement',
        `ALTER TABLE items NO FORCE ROW LEVEL SECURITY, ${key}, FORCE ROW LEVEL SECURITY;`,
        'doc_fk',
      ],
    ])('%s is a violation, and a dataMigrations entry allows it', (_, sql, name) => {
      expect(violations(sql)).toEqual([refusal(name)]);
      expect(violations(sql, { dataMigrations: { '0001_m.sql': REASON } })).toEqual([]);
    });

    it.each([
      ['NOT VALID', `ALTER TABLE items ${key} NOT VALID;`],
      ['NOT ENFORCED', `ALTER TABLE items ${key} NOT ENFORCED;`],
      [
        'a key that stops being enforced',
        `ALTER TABLE items ${key} NOT VALID; ALTER TABLE items ALTER CONSTRAINT doc_fk NOT ENFORCED;`,
      ],
      ['a new column without a default', 'ALTER TABLE items ADD COLUMN plain_id int REFERENCES plain (id);'],
      [
        'a CHECK constraint',
        'ALTER TABLE items ADD CONSTRAINT c CHECK (id > 0) NOT VALID; ALTER TABLE items VALIDATE CONSTRAINT c;',
      ],
      [
        'NO FORCE before and FORCE after',
        `ALTER TABLE items NO FORCE ROW LEVEL SECURITY; ALTER TABLE docs NO FORCE ROW LEVEL SECURITY; ALTER TABLE items ${key}; ALTER TABLE items FORCE ROW LEVEL SECURITY; ALTER TABLE docs FORCE ROW LEVEL SECURITY;`,
      ],
      [
        'a key of a table without FORCE',
        'ALTER TABLE plain ADD CONSTRAINT s FOREIGN KEY (id) REFERENCES plain (id);',
      ],
    ])('%s is not judged', (_, sql) => {
      expect(violations(sql)).toEqual([]);
    });

    it('a table of the same migration has no rows to check, unless the migration writes them', () => {
      const run = (rows: string) =>
        check([`${created}\n${rows}\nALTER TABLE items ${key};`], {}, scope).violations;
      const row = "INSERT INTO items (project_id) VALUES ('11111111-1111-4111-8111-111111111111');";
      const refused = [refusal('doc_fk').replace('0001', '0000')];
      expect(run('')).toEqual([]);
      expect(run('INSERT INTO plain (body) VALUES (1);')).toEqual([]);
      expect(run(row)).toEqual(refused);
      expect(run('COPY items (project_id) FROM stdin;')).toEqual(refused);
      // Created conditionally, it may have been there with its rows.
      expect(
        check(
          [
            `${created.replace('CREATE TABLE "items"', 'CREATE TABLE IF NOT EXISTS "items"').replace('ADD COLUMN doc_id', 'ADD COLUMN IF NOT EXISTS doc_id')}\nALTER TABLE items ${key};`,
          ],
          {},
          scope,
        ).violations,
      ).toEqual(refused);
    });

    it('of a partitioned table the partitions are checked, an attached one too', () => {
      const parted = (partition: string) =>
        `${created.replace('CREATE TABLE "items" ("id" serial PRIMARY KEY, "project_id" uuid NOT NULL, "body" text);', 'CREATE TABLE items (id int, project_id uuid NOT NULL) PARTITION BY HASH (project_id);')}\n${partition}`;
      const protect = scopePolicySql(scopeOf(['part']));
      const own = parted(`CREATE TABLE part PARTITION OF items DEFAULT;\n${protect}`);
      expect(violations(`ALTER TABLE items ${key};`, {}, own)).toEqual([refusal('doc_fk', 'items', 'part')]);
      const apart = parted(
        `CREATE TABLE part (id int, project_id uuid NOT NULL, doc_id int);\n${protect}\nALTER TABLE items ${key};`,
      );
      expect(violations('ALTER TABLE items ATTACH PARTITION part DEFAULT;', {}, apart)).toEqual([
        refusal('doc_fk', 'items', 'part'),
      ]);
    });
  });

  it('a temporary table is not judged; SQL that is not parsed is a violation, not "clean"', () => {
    expect(
      check([`${CREATE_ITEMS}\n${PROTECT}`, 'CREATE TEMP TABLE scratch (project_id uuid);']).violations,
    ).toEqual([]);
    expect(check([`${CREATE_ITEMS}\n${PROTECT}`, "SELECT 'oops"]).violations).toEqual([
      "0001_m.sql: SQL not parsed (unclosed literal '…)",
    ]);
  });
});
