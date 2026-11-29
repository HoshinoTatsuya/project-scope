import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A migrations directory in a temporary folder (path → text), removed after `read`. */
export const withMigrationDirectory = <T>(files: Record<string, string>, read: (dir: string) => T): T => {
  const dir = mkdtempSync(join(tmpdir(), 'project-scope-migrations-'));
  try {
    for (const [path, sql] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), sql);
    }
    return read(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
