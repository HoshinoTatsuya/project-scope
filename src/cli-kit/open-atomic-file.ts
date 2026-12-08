import { closeSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import type { AtomicFile } from './atomic-file.type';
import { CliUsageError } from './cli-usage.error';

/**
 * Opens a temporary file next to `path` NOW, so an unwritable report path is a usage error before any
 * connection, and writes the report later by rename: a reader never sees half a file, and `rename`
 * replaces an existing file on Windows too. The temporary name carries the pid; `wx` refuses to
 * follow a planted file.
 */
export function openAtomicFile(path: string, flag: string): AtomicFile {
  const target = resolve(path);
  const temporary = join(dirname(target), `.${basename(target)}.${process.pid}.tmp`);
  let descriptor: number;
  try {
    descriptor = openSync(temporary, 'wx');
  } catch (error) {
    const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
    throw new CliUsageError(`${flag}: cannot write next to ${target} (${String(code ?? 'error')})`);
  }
  let open = true;
  const close = (): void => {
    if (open) {
      open = false;
      closeSync(descriptor);
    }
  };
  return {
    path: target,
    write: (content) => {
      writeFileSync(descriptor, content);
      close();
      renameSync(temporary, target);
    },
    discard: () => {
      close();
      rmSync(temporary, { force: true });
    },
  };
}
