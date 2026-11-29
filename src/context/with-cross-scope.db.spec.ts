import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';

import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { CrossScopeRefusedError } from '../errors/cross-scope-refused.error';
import { ScopeConflictError } from '../errors/scope-conflict.error';
import { defineProjectScope } from '../scope/define-project-scope';
import { bodiesOf } from '../testing/bodies-of';
import { createScopeTables } from '../testing/create-scope-tables';
import { describeDb } from '../testing/describe-db';
import { PROJECT } from '../testing/project.constant';
import { rejectionOf } from '../testing/rejection-of';
import { createScopeTestDatabase } from '../testing/scope-test-database';
import type { ScopeTestDatabase } from '../testing/scope-test-database.type';
import type { ProjectScope } from '../types/project-scope.type';
import { withCrossScope } from './with-cross-scope';
import { withScope } from './with-scope';

const REASON = { reason: 'nightly cleanup of outdated rows of all projects' };

const bodies = async (client: PoolClient): Promise<string[]> => {
  const { rows } = await client.query<{ body: string }>('SELECT body FROM items ORDER BY body');
  return rows.map((row) => row.body);
};

describeDb('cross-scope access — only with a separate role and a reason [PG_TEST_URL required]', () => {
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

  it('under the cross-scope access role the work sees all scopes, the reason is in a transaction parameter', async () => {
    const seen = await withCrossScope(database.maintenanceDb, scope, REASON, async (_tx, client) => {
      const { rows } = await client.query<{ reason: string }>('SELECT current_setting($1, true) AS reason', [
        scope.reasonSetting,
      ]);
      return { rows: await bodies(client), reason: rows[0]?.reason };
    });
    expect(seen).toEqual({ rows: ['a.1', 'a.2', 'b.1'], reason: REASON.reason });
    const { rows } = await database.maintenance.query<{ reason: string | null }>(
      'SELECT current_setting($1, true) AS reason',
      [scope.reasonSetting],
    );
    expect(rows[0]?.reason ?? '').toBe('');
  });

  it('the application role gets a refusal BEFORE the work, not an empty set', async () => {
    let ran = false;
    const error = await rejectionOf(
      withCrossScope(database.appDb, scope, REASON, async () => {
        ran = true;
      }),
    );
    expect(error).toBeInstanceOf(CrossScopeRefusedError);
    expect(String(error)).toContain(`only under "${database.roles.maintenance}"`);
    expect(ran).toBe(false);
  });

  it('the application role cannot become the cross-scope access role through SET ROLE', async () => {
    const error = await rejectionOf(database.app.query(`SET ROLE ${database.roles.maintenance}`));
    expect((error as { code?: string }).code).toBe('42501');
  });

  it('the twin of the reason refusals: a line break, a tab and emoji are allowed; exactly 10 visible characters are accepted', async () => {
    for (const reason of ['cleanup\nof old rows', 'cleanup\tof old 🚀', '🚀'.repeat(10)]) {
      expect(await withCrossScope(database.maintenanceDb, scope, { reason }, async () => 'accepted')).toBe(
        'accepted',
      );
    }
  });

  it('without a reason, with a short reason and for a scope without a role — a refusal before the query', async () => {
    let acquired = 0;
    const counted = (): void => {
      acquired += 1;
    };
    database.maintenance.on('acquire', counted);
    try {
      for (const why of [
        { reason: '' },
        { reason: '   x   ' },
        { reason: 'x'.repeat(1_001) },
        { reason: `${REASON.reason} \ud800` },
        // Invisible characters do not add length: the zero-width space, the filler U+3164, BOM.
        { reason: '\u200b'.repeat(12) },
        { reason: `ab${'\u3164'.repeat(10)}` },
        { reason: `abc${'\ufeff'.repeat(10)}` },
        { reason: `ab${' '.repeat(10)}cd` },
        // A control character (ESC would recolour the output of the audit log).
        { reason: `${REASON.reason} \u001b[2J` },
      ]) {
        expect(
          await rejectionOf(withCrossScope(database.maintenanceDb, scope, why, async () => 1)),
        ).toBeInstanceOf(CrossScopeRefusedError);
      }
      const withoutRole = defineProjectScope({
        setting: scope.setting,
        column: scope.column,
        columnType: scope.columnType,
        tables: [...scope.tables],
      });
      const error = await rejectionOf(
        withCrossScope(database.maintenanceDb, withoutRole, REASON, async () => 1),
      );
      expect(String(error)).toContain('has no maintenanceRole');
      expect(acquired).toBe(0);
    } finally {
      database.maintenance.off('acquire', counted);
    }
  });

  it('cross-scope access and a scope do not nest in each other', async () => {
    const inScope = await rejectionOf(
      withScope(database.appDb, scope, PROJECT.a, () =>
        withCrossScope(database.maintenanceDb, scope, REASON, async (_tx, client) => bodies(client)),
      ),
    );
    expect(inScope).toBeInstanceOf(ScopeConflictError);
    const inCross = await rejectionOf(
      withCrossScope(database.maintenanceDb, scope, REASON, () =>
        withScope(database.appDb, scope, PROJECT.a, async (_tx, client) => bodies(client)),
      ),
    );
    expect(inCross).toBeInstanceOf(ScopeConflictError);
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });

  it('a cross-scope access work that set the scope context or replaced the reason — ScopeConflictError and a rollback', async () => {
    for (const [setting, value] of [
      [scope.setting, PROJECT.a],
      [scope.reasonSetting, 'another reason, not the one that was passed'],
    ] as const) {
      const error = await rejectionOf(
        withCrossScope(database.maintenanceDb, scope, REASON, async (_tx, client) => {
          await client.query("INSERT INTO items (project_id, body) VALUES ($1, 'cross')", [PROJECT.b]);
          await client.query('SELECT set_config($1, $2, true)', [setting, value]);
        }),
      );
      expect([setting, error]).toEqual([setting, expect.any(ScopeConflictError)]);
    }
    expect(await bodiesOf(database.admin, 'items')).toEqual(['a.1', 'a.2', 'b.1']);
  });

  it('the scope context set in the cross-scope access session before the call — a refusal BEFORE the work', async () => {
    const single = database.pool('maintenance', 1);
    await single.query(`SET app.project_id = '${PROJECT.a}'`);
    let ran = false;
    try {
      const error = await rejectionOf(
        withCrossScope(drizzle({ client: single }), scope, REASON, async () => {
          ran = true;
        }),
      );
      expect(error).toBeInstanceOf(CrossScopeRefusedError);
      expect(String(error)).toContain('a session SET');
      expect(ran).toBe(false);
    } finally {
      await single.query('RESET app.project_id');
    }
  });

  it('a session reason from a cross-scope access work does not go to the next owner of the connection', async () => {
    const single = database.pool('maintenance', 1);
    await withCrossScope(drizzle({ client: single }), scope, REASON, (_tx, client) =>
      client.query('SELECT set_config($1, $2, false)', [scope.reasonSetting, REASON.reason]),
    );
    const { rows } = await single.query<{ reason: string | null }>(
      'SELECT current_setting($1, true) AS reason',
      [scope.reasonSetting],
    );
    expect(rows[0]?.reason ?? '').toBe('');
  });
});
