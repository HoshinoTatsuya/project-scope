import { SCOPE_CONFIG_KEYS } from '../constants/scope-config-keys.constant';
import { ScopeConfigError } from '../errors/scope-config.error';
import type { ProjectScope } from '../types/project-scope.type';
import type { ScopeColumnType } from '../types/scope-column-type.type';
import { defineProjectScope } from './define-project-scope';
import { duplicateJsonKey } from './duplicate-json-key';

/**
 * The scope from the text of `scope.json` (`ScopeConfig`). Fails closed (`ScopeConfigError`):
 * `version` must be 1, every required key present, NO unknown key and no key twice in one object (`JSON.parse`
 * keeps the last silently) (a typo such as `maintenaceRole`
 * would otherwise drop the maintenance role and with it the membership check), and the values pass
 * `defineProjectScope` (an empty table list protects nothing). A UTF-8 byte order mark is accepted;
 * a NUL character means the file was saved as UTF-16 (PowerShell `Out-File`): a refusal that says so.
 */
export function readScopeConfig(text: string): ProjectScope {
  const fail = (message: string): never => {
    throw new ScopeConfigError(`scope config: ${message}`);
  };
  if (typeof text !== 'string') {
    fail('the text must be a string');
  }
  if (text.includes('\u0000')) {
    fail('the file has NUL characters: save it as UTF-8 (it looks like UTF-16)');
  }
  const body = text.startsWith('\uFEFF') ? text.slice(1) : text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    fail(`not valid JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  const duplicate = duplicateJsonKey(body);
  if (duplicate !== null) {
    fail(
      `the key ${JSON.stringify(duplicate)} appears twice in one object (JSON keeps the last one silently)`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    fail('the top level must be an object');
  }
  const record = parsed as Record<string, unknown>;
  const known: readonly string[] = [...SCOPE_CONFIG_KEYS.required, ...SCOPE_CONFIG_KEYS.optional];
  const unknown = Object.keys(record).filter((key) => !known.includes(key));
  if (unknown.length > 0) {
    fail(`unknown key ${unknown.map((key) => JSON.stringify(key)).join(', ')} (known: ${known.join(', ')})`);
  }
  const missing = SCOPE_CONFIG_KEYS.required.filter((key) => !(key in record));
  if (missing.length > 0) {
    fail(`missing key ${missing.join(', ')}`);
  }
  if (record.version !== 1) {
    fail(`version must be 1, got ${JSON.stringify(record.version)}`);
  }
  const role = record.maintenanceRole;
  if (role !== undefined && role !== null && typeof role !== 'string') {
    fail('maintenanceRole must be a string, or null or left out when there is no maintenance role');
  }
  try {
    return defineProjectScope({
      setting: record.setting as string,
      column: record.column as string,
      columnType: record.columnType as ScopeColumnType,
      tables: record.tables as string[],
      ...(typeof role === 'string' ? { maintenanceRole: role } : {}),
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}
