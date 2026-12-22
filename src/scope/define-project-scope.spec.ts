import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import type { ProjectScopeOptions } from '../types/project-scope-options.type';
import { defineProjectScope } from './define-project-scope';

const VALID: ProjectScopeOptions = {
  setting: 'app.project_id',
  column: 'project_id',
  columnType: SCOPE_COLUMN_TYPE.uuid,
  tables: ['public.items', 'audit.events', 'notes'],
  maintenanceRole: 'app_maintenance',
};

describe('defineProjectScope', () => {
  it('normalizes and freezes the description; the policy names and the reason parameter come from setting', () => {
    const scope = defineProjectScope(VALID);
    expect(scope).toEqual({
      setting: 'app.project_id',
      column: 'project_id',
      columnType: 'uuid',
      tables: ['audit.events', 'items', 'notes'],
      maintenanceRole: 'app_maintenance',
      policyName: 'scope_app_project_id',
      maintenancePolicyName: 'scope_app_project_id_maintenance',
      reasonSetting: 'app.project_id_cross_reason',
    });
    expect(Object.isFrozen(scope)).toBe(true);
    expect(Object.isFrozen(scope.tables)).toBe(true);
    expect(defineProjectScope({ ...VALID, maintenanceRole: undefined } as never).maintenanceRole).toBeNull();
  });

  it.each([
    ['setting without a prefix', { setting: 'project_id' }, 'setting'],
    ['setting in upper case', { setting: 'App.project_id' }, 'setting'],
    ['setting with a quote', { setting: "app.x'--" }, 'setting'],
    ['a column with a space', { column: 'project id' }, 'column'],
    ['a column with a dot', { column: 'project.id' }, 'column'],
    ['an unknown type', { columnType: 'json' }, 'columnType'],
    ['an empty table list', { tables: [] }, 'tables is empty'],
    ['a table in quotes', { tables: ['"items"'] }, 'table'],
    ['three name parts', { tables: ['a.b.c'] }, 'table'],
    [
      'a repeated table (public and without a schema)',
      { tables: ['items', 'public.items'] },
      'repeated: items',
    ],
    ['a role with a hyphen', { maintenanceRole: 'app-maint' }, 'maintenanceRole'],
    ['every role as the maintenance role', { maintenanceRole: 'public' }, 'means every role'],
    ['no role as the maintenance role', { maintenanceRole: 'NONE' }, 'is not a role'],
    ['a setting that is too long', { setting: `app.${'x'.repeat(60)}` }, 'longer than 63'],
    [
      'the policy name would coincide with the cross-scope access policy of another scope',
      { setting: 'app.x_maintenance' },
      '_maintenance',
    ],
    [
      'the parameter would coincide with the reason of another scope',
      { setting: 'app.project_id_cross_reason' },
      '_cross_reason',
    ],
  ])('%s is a refusal', (_label, patch, message) => {
    expect(() => defineProjectScope({ ...VALID, ...patch } as ProjectScopeOptions)).toThrow(message);
  });

  it('a misspelled option is named, not dropped', () => {
    expect(() => defineProjectScope({ ...VALID, maintenaceRole: 'x' } as ProjectScopeOptions)).toThrow(
      'unknown key "maintenaceRole"',
    );
  });
});
