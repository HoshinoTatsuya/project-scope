import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { MIGRATION_LAYOUT } from '../constants/migration-layout.constant';
import type { MigrationFile } from '../types/migration-file.type';
import type { MigrationLayout } from '../types/migration-layout.type';
import { migrationDirectory } from './migration-directory';
import { orderedMigrations } from './ordered-migrations';
import { upSection } from './up-section';

/**
 * The migrations of a directory — exactly those and in the order that the layout tool
 * applies (`MIGRATION_LAYOUT`, the rules are in `orderedMigrations`): drizzle —
 * by `meta/_journal.json`, Flyway — the tree by version, golang-migrate —
 * the top-level `*.up.*` by number, dbmate — the `-- migrate:up` section of the
 * top-level files by name. The layout is not guessed: if there is a drizzle journal it is
 * drizzle, otherwise without `layout` it is an exception, not a string sort (that puts
 * `V10__` before `V2__`). Another layout is a ready list `MigrationFile[]`
 * in the order of application. No directory is an exception, not "zero migrations".
 */
export function readMigrationFiles(dir: string, layout?: MigrationLayout): MigrationFile[] {
  // No directory gives ENOENT right away, not "the layout is not determined".
  statSync(dir);
  const effective =
    layout ?? (existsSync(join(dir, 'meta', '_journal.json')) ? MIGRATION_LAYOUT.drizzle : undefined);
  if (effective === undefined || !Object.values<string>(MIGRATION_LAYOUT).includes(effective)) {
    throw new Error(
      `readMigrationFiles: the layout of ${dir} is not determined — there is no drizzle meta/_journal.json; set layout (${Object.values(MIGRATION_LAYOUT).join(' | ')}) or pass a MigrationFile[] list`,
    );
  }
  const recursive = effective === MIGRATION_LAYOUT.flyway || effective === MIGRATION_LAYOUT.drizzle;
  return orderedMigrations(dir, effective, migrationDirectory(dir, recursive)).map((name) => {
    const sql = readFileSync(join(dir, name), 'utf8');
    return { name, sql: effective === MIGRATION_LAYOUT.dbmate ? upSection(name, sql) : sql };
  });
}
