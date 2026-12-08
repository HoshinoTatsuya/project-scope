import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import { SCOPE_PROBLEM_TEXT } from '../constants/scope-problem-text.constant';
import { ScopeConfigError } from '../errors/scope-config.error';
import { defineProjectScope } from './define-project-scope';
import { readScopeConfig } from './read-scope-config';
import { scopeConfig } from './scope-config';

/** scope.json fails closed: every refusal names the key, nothing is guessed or dropped. */
describe('readScopeConfig and scopeConfig', () => {
  const scope = defineProjectScope({
    setting: 'app.tenant_id',
    column: 'tenant_id',
    columnType: 'uuid',
    tables: ['invoices', 'audit.events'],
    maintenanceRole: 'maintenance',
  });
  const text = (change: Record<string, unknown> = {}): string =>
    JSON.stringify({ ...scopeConfig(scope), ...change });
  const refusal = (input: string): string => {
    try {
      readScopeConfig(input);
    } catch (error) {
      expect(error).toBeInstanceOf(ScopeConfigError);
      return (error as Error).message;
    }
    throw new Error('a refusal was expected');
  };

  it('a round trip: scopeConfig → JSON → readScopeConfig gives the same scope; a BOM is accepted', () => {
    expect(readScopeConfig(text())).toEqual(scope);
    expect(readScopeConfig(`\uFEFF${text()}`)).toEqual(scope);
    expect(scopeConfig(scope)).toEqual({
      version: 1,
      setting: 'app.tenant_id',
      column: 'tenant_id',
      columnType: 'uuid',
      tables: ['audit.events', 'invoices'],
      maintenanceRole: 'maintenance',
    });
    const without = readScopeConfig(text({ maintenanceRole: undefined }));
    expect(without.maintenanceRole).toBeNull();
    expect(readScopeConfig(text({ maintenanceRole: null })).maintenanceRole).toBeNull();
    expect(scopeConfig(without)).not.toHaveProperty('maintenanceRole');
  });

  it('refusals: version, unknown and missing keys, types, empty tables, not JSON, not an object, UTF-16', () => {
    expect(refusal(text({ version: 2 }))).toMatch(/version must be 1, got 2/);
    expect(refusal(text({ version: '1' }))).toMatch(/version must be 1/);
    expect(refusal(text({ maintenaceRole: 'x' }))).toMatch(/unknown key "maintenaceRole"/);
    expect(refusal(JSON.stringify({ version: 1, setting: 'app.x', tables: ['a'] }))).toMatch(
      /missing key column, columnType/,
    );
    expect(refusal(text({ maintenanceRole: 7 }))).toMatch(/maintenanceRole must be a string/);
    expect(refusal(text({ tables: [] }))).toMatch(/protects nothing/);
    expect(refusal(text({ columnType: 'json' }))).toMatch(/columnType/);
    expect(refusal('{"version":1,')).toMatch(/not valid JSON/);
    expect(refusal('[]')).toMatch(/top level must be an object/);
    expect(refusal('{\u0000"')).toMatch(/UTF-16/);
  });

  it('SCOPE_PROBLEM_TEXT has a line for exactly the codes of SCOPE_PROBLEM', () => {
    expect(Object.keys(SCOPE_PROBLEM_TEXT).sort()).toEqual(Object.values(SCOPE_PROBLEM).sort());
    expect(Object.values(SCOPE_PROBLEM_TEXT).every((line) => line.length > 20 && !line.endsWith('.'))).toBe(
      true,
    );
  });
});
