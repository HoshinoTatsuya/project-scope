import { parseArgs } from 'node:util';

import type { CliArgs } from './cli-args.type';
import type { CliArgsSpec } from './cli-args-spec.type';
import { CliUsageError } from './cli-usage.error';
import { looksLikeConnectionString } from './looks-like-connection-string';

/**
 * Reads long flags (`--name value`, `--name=value`) and positionals against `spec`, with its own
 * messages instead of those of `node:util`: those quote the offending argument, and an argument may be
 * a pasted connection string. A value is never echoed; a flag name only when it is a plain name.
 * Any argument that looks like a connection string is refused first, whatever its position.
 */
export function readCliArgs(argv: readonly string[], spec: CliArgsSpec): CliArgs {
  if (argv.some(looksLikeConnectionString)) {
    throw new CliUsageError(
      'a connection string on the command line is visible in the process list and CI logs; put it in DATABASE_URL (or name another variable with --url-env)',
    );
  }
  const { tokens } = parseArgs({ args: [...argv], strict: false, allowPositionals: true, tokens: true });
  const strings: Record<string, string> = {};
  const lists: Record<string, string[]> = {};
  const flags = new Set<string>();
  const positionals: string[] = [];
  const shown = (name: string): string =>
    /^[A-Za-z0-9][A-Za-z0-9-]{0,40}$/.test(name) ? `--${name}` : 'an option';
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) {
      continue;
    }
    if (token.kind === 'positional') {
      positionals.push(token.value);
      continue;
    }
    if (token.kind === 'option-terminator') {
      throw new CliUsageError('"--" is not accepted');
    }
    if (token.rawName.startsWith('-') && !token.rawName.startsWith('--')) {
      throw new CliUsageError(
        `short options are not accepted (${token.rawName.length <= 3 ? token.rawName : 'an option'}); use the long form`,
      );
    }
    const name = token.name;
    if (spec.flags.includes(name)) {
      if (token.value !== undefined) {
        throw new CliUsageError(`${shown(name)} takes no value`);
      }
      flags.add(name);
      continue;
    }
    if (!spec.strings.includes(name) && !spec.lists.includes(name)) {
      throw new CliUsageError(`unknown option ${shown(name)}`);
    }
    let value = token.value;
    if (value === undefined) {
      // `--name value`: parseArgs without a schema reads the next argument as a positional.
      const next = tokens[index + 1];
      if (next?.kind !== 'positional') {
        throw new CliUsageError(`${shown(name)} needs a value`);
      }
      value = next.value;
      index += 1;
    }
    if (spec.lists.includes(name)) {
      lists[name] = [...(lists[name] ?? []), value];
    } else {
      strings[name] = value;
    }
  }
  if (positionals.length > spec.maxPositionals) {
    throw new CliUsageError('unexpected extra argument (not echoed)');
  }
  return { strings, lists, flags, positionals };
}
