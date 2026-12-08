import { resolve } from 'node:path';

import type { CliArgs } from '../cli-kit/cli-args.type';
import { CliUsageError } from '../cli-kit/cli-usage.error';
import { ScopeConfigError } from '../errors/scope-config.error';
import { defineProjectScope } from '../scope/define-project-scope';
import { readScopeConfig } from '../scope/read-scope-config';
import type { ScopeColumnType } from '../types/scope-column-type.type';
import type { ScopeInput } from './scope-input.type';

/**
 * The scope from `--config FILE` OR from the flags, never both (no merging: which one would win is a
 * guess), never neither, never a partial flag set (the missing flags are named). No discovery of
 * tables from the database: a list derived from the catalog agrees with whatever the catalog is.
 */
export function scopeFromArgs(
  args: CliArgs,
  cwd: string,
  readFile: (path: string) => Uint8Array,
): ScopeInput {
  const flagNames = ['setting', 'column', 'column-type', 'maintenance-role'];
  const given = [
    ...flagNames.filter((name) => name in args.strings),
    ...('table' in args.lists ? ['table'] : []),
  ];
  const config = args.strings.config;
  if (config !== undefined && given.length > 0) {
    throw new CliUsageError(
      `give the scope either with --config or with flags, not both (also given: ${given.map((name) => `--${name}`).join(', ')})`,
    );
  }
  if (config !== undefined) {
    const path = resolve(cwd, config);
    let bytes: Uint8Array;
    try {
      bytes = readFile(path);
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
      throw new CliUsageError(`--config: cannot read ${path} (${String(code ?? 'error')})`);
    }
    if (
      (bytes[0] === 0xff && bytes[1] === 0xfe) ||
      (bytes[0] === 0xfe && bytes[1] === 0xff) ||
      bytes.includes(0)
    ) {
      throw new CliUsageError(
        `--config: ${path} is UTF-16 (PowerShell Out-File writes it); save it as UTF-8 (Set-Content -Encoding utf8)`,
      );
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    try {
      return { scope: readScopeConfig(text), configPath: path, configText: text };
    } catch (error) {
      if (error instanceof ScopeConfigError) {
        throw new CliUsageError(`--config ${path}: ${error.message}`);
      }
      throw error;
    }
  }
  if (given.length === 0) {
    throw new CliUsageError(
      'the scope is required: --config scope.json, or --setting, --column, --column-type and --table',
    );
  }
  const missing = ['setting', 'column', 'column-type', 'table'].filter(
    (name) => !(name in args.strings) && !(name in args.lists),
  );
  if (missing.length > 0) {
    throw new CliUsageError(
      `the scope flags are incomplete: missing ${missing.map((name) => `--${name}`).join(', ')}`,
    );
  }
  try {
    const maintenanceRole = args.strings['maintenance-role'];
    return {
      scope: defineProjectScope({
        setting: args.strings.setting as string,
        column: args.strings.column as string,
        columnType: args.strings['column-type'] as ScopeColumnType,
        tables: args.lists.table as string[],
        ...(maintenanceRole === undefined ? {} : { maintenanceRole }),
      }),
      configPath: null,
      configText: null,
    };
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
}
