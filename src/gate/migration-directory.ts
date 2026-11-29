import { lstatSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import type { MigrationDirectory } from '../types/migration-directory.type';

/**
 * The files of a migrations directory as the tool sees them: `recursive` is the whole
 * tree (Flyway, drizzle-kit), otherwise only the top level (golang-migrate
 * and dbmate do not read subdirectories — the answers of the tools themselves are in
 * `src/testing/layout-oracle`), and the files of subdirectories separately, so that
 * a migration-like file there is a refusal rather than silently skipped.
 *
 * A symbolic link to a directory is a refusal: whether the tool follows it and whether there is
 * a cycle cannot be determined (a raw ELOOP instead of the gate's answer). A link to a file
 * is read as a file.
 */
export function migrationDirectory(dir: string, recursive: boolean): MigrationDirectory {
  const visible: string[] = [];
  const nested: string[] = [];
  const walk = (current: string, prefix: string, depth: number): void => {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      const relative = `${prefix}${name}`;
      const link = lstatSync(path).isSymbolicLink();
      if (statSync(path).isDirectory()) {
        if (link) {
          throw new Error(
            `readMigrationFiles: ${relative} — a symbolic link to a directory: whether the tool follows it and whether there is a cycle cannot be determined`,
          );
        }
        walk(path, `${relative}/`, depth + 1);
      } else {
        (depth === 0 || recursive ? visible : nested).push(relative);
      }
    }
  };
  walk(dir, '', 0);
  return { visible, nested };
}
