import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { MIGRATION_LAYOUT } from '../constants/migration-layout.constant';
import type { MigrationDirectory } from '../types/migration-directory.type';
import type { MigrationLayout } from '../types/migration-layout.type';
import { compareVersions } from './compare-versions';
import { versionKey } from './version-key';

/**
 * The migration paths (relative to `dir`, with `/`) in the order of application — exactly
 * those that the layout tool applies forward. The rules follow the behaviour of the
 * tools themselves (the answers are recorded in `src/testing/layout-oracle/answers.json`,
 * the versions are there too): drizzle-orm — the journal (0.x) or the directory names by localeCompare (1.0); Flyway — the tree, `V` case-sensitive,
 * the `.sql` suffix in any case, versions as numbers, `R__` last
 * by description; golang-migrate — the top level, `<number>_<name>.up.<any
 * extension>`; dbmate — the top level, `<digits>….sql`, by the file name.
 *
 * A refusal (an exception), not a silent skip:
 * - what the tool itself refuses on: a repeated version, a drizzle journal with
 *   a `when` that does not grow (drizzle-orm skips such an entry on an existing database),
 *   a journal file that does not exist;
 * - a migration-like file (`.sql` in any case or a name by the layout
 *   pattern) that the tool will not apply: in a subdirectory for
 *   golang-migrate and dbmate, outside the drizzle journal, with a name not by the layout
 *   (the Flyway callback `afterMigrate.sql`, `v2__…`) — the gate and the database would diverge.
 */
export function orderedMigrations(dir: string, layout: MigrationLayout, files: MigrationDirectory): string[] {
  const base = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
  const sqlLike = (path: string): boolean => /\.sql$/i.test(path);
  const refuse = (paths: readonly string[], why: string): never => {
    throw new Error(`readMigrationFiles (${layout}): ${paths.join(', ')} — ${why}`);
  };
  /** Migration-like files that the tool will not apply (except the `skip` undos). */
  const strays = (
    applied: readonly string[],
    skip: RegExp | null,
    looksLike: RegExp | null,
    why = 'the name is not by the layout: the tool will not apply such a file',
  ): void => {
    const nested = files.nested.filter((path) => sqlLike(path) || (looksLike?.test(base(path)) ?? false));
    if (nested.length > 0) {
      refuse(
        nested,
        'a file in a subdirectory: the tool does not read subdirectories, such a file is not applied',
      );
    }
    const stray = files.visible.filter(
      (path) => sqlLike(path) && !applied.includes(path) && !(skip?.test(base(path)) ?? false),
    );
    if (stray.length > 0) {
      refuse(stray, why);
    }
  };
  /** A repeated version is a refusal of the tool. */
  const unique = <T extends { path: string }>(
    entries: T[],
    keyOf: (entry: T) => string,
    what: string,
  ): T[] => {
    const seen = new Map<string, string>();
    for (const entry of entries) {
      const key = keyOf(entry);
      const first = seen.get(key);
      if (first !== undefined) {
        refuse([first, entry.path], `${what} ${key} occurs twice — the tool refuses on this`);
      }
      seen.set(key, entry.path);
    }
    return entries;
  };
  switch (layout) {
    case MIGRATION_LAYOUT.drizzle: {
      const journalPath = join(dir, 'meta', '_journal.json');
      if (!existsSync(journalPath)) {
        // drizzle-kit 1.0 without a journal: a directory per migration. drizzle-orm 1.0 orders them by
        // the directory name with localeCompare (its readMigrationFiles), not by code units: with
        // the same 14-digit time `…_a` goes before `…_B`, which a plain sort() would reverse.
        const folders = files.visible.filter((path) => /^[^/]+\/migration\.sql$/.test(path));
        strays(folders, null, null);
        const folderOf = (path: string): string => path.slice(0, path.indexOf('/'));
        return [...folders].sort((a, b) => folderOf(a).localeCompare(folderOf(b)));
      }
      const raw = readFileSync(journalPath, 'utf8');
      // A BOM at the start: drizzle-orm parses the journal with JSON.parse without removing it and
      // refuses — the gate refuses too, rather than reading what the tool will not apply.
      if (raw.startsWith('\ufeff')) {
        return refuse(
          ['meta/_journal.json'],
          'starts with a BOM — drizzle-orm refuses on it (save the file without a BOM)',
        );
      }
      let journal: { entries?: { tag?: unknown; when?: unknown }[] };
      try {
        journal = JSON.parse(raw) as typeof journal;
      } catch (error) {
        return refuse(
          ['meta/_journal.json'],
          `not JSON (${error instanceof Error ? error.message : String(error)})`,
        );
      }
      if (!Array.isArray(journal.entries)) {
        return refuse(['meta/_journal.json'], 'no entries');
      }
      let previous: { when: number; path: string } | null = null;
      const ordered = journal.entries.map((entry) => {
        const path = `${String(entry.tag)}.sql`;
        if (typeof entry.tag !== 'string' || !files.visible.includes(path)) {
          return refuse([path], 'is in the journal, but there is no file');
        }
        // drizzle-orm applies an entry only if its when is GREATER than the when of the last applied one.
        if (typeof entry.when !== 'number' || !Number.isFinite(entry.when)) {
          return refuse(
            [path],
            'the journal has no number when — drizzle-orm skips such an entry on an existing database',
          );
        }
        if (previous !== null && entry.when <= previous.when) {
          return refuse(
            [previous.path, path],
            `when ${entry.when} is not greater than ${previous.when} of the previous journal entry — drizzle-orm skips it on an existing database (it applies only a when greater than the last applied one)`,
          );
        }
        previous = { when: entry.when, path };
        return path;
      });
      strays(
        ordered,
        null,
        null,
        'is not in meta/_journal.json — drizzle will not apply it (add it to the journal or remove it)',
      );
      return ordered;
    }
    case MIGRATION_LAYOUT.flyway: {
      const suffix = '\\.[sS][qQ][lL]';
      const versioned = unique(
        files.visible.flatMap((path) => {
          const version = new RegExp(`^V(\\d+(?:[._]\\d+)*)__.+${suffix}$`).exec(base(path))?.[1];
          return version === undefined ? [] : [{ path, version }];
        }),
        (entry) => versionKey(entry.version),
        'version',
      ).sort((a, b) => compareVersions(a.version, b.version));
      // The description of R__ is the name without the prefix and the suffix, `_` → space; the order is by it, as Java strings (UTF-16).
      const repeatable = unique(
        files.visible.flatMap((path) => {
          const description = new RegExp(`^R__(.+)${suffix}$`).exec(base(path))?.[1];
          return description === undefined ? [] : [{ path, description: description.replaceAll('_', ' ') }];
        }),
        (entry) => entry.description,
        'repeatable migration description',
      ).sort((a, b) => (a.description < b.description ? -1 : a.description > b.description ? 1 : 0));
      const applied = [...versioned, ...repeatable].map((entry) => entry.path);
      strays(applied, /^U\d/, null);
      return applied;
    }
    case MIGRATION_LAYOUT.golangMigrate: {
      // The golang-migrate pattern: ^([0-9]+)_(.*)\.(down|up)\.(.*)$, the version is a uint64.
      const pattern = /^([0-9]+)_(.*)\.(down|up)\.(.*)$/;
      const up = files.visible.flatMap((path) => {
        const match = pattern.exec(base(path));
        return match === null || match[3] !== 'up' ? [] : [{ path, version: BigInt(match[1] ?? '') }];
      });
      const huge = up.filter((entry) => entry.version > 0xffff_ffff_ffff_ffffn);
      if (huge.length > 0) {
        refuse(
          huge.map((entry) => entry.path),
          'the number is greater than uint64: the tool will not apply such a file',
        );
      }
      const applied = unique(up, (entry) => String(entry.version), 'version')
        .sort((a, b) => (a.version < b.version ? -1 : a.version > b.version ? 1 : 0))
        .map((entry) => entry.path);
      strays(applied, /^[0-9]+_.*\.down\./, pattern);
      return applied;
    }
    case MIGRATION_LAYOUT.dbmate: {
      // dbmate: ^(\d+).*\.sql$ (the suffix in lower case), the version is digits as a string, the order is by the file name.
      const pattern = /^(\d+).*\.sql$/;
      const applied = unique(
        files.visible.flatMap((path) => {
          const version = pattern.exec(base(path))?.[1];
          return version === undefined ? [] : [{ path, version }];
        }),
        (entry) => entry.version,
        'version',
      )
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .map((entry) => entry.path);
      strays(applied, null, pattern);
      return applied;
    }
    default:
      return refuse([dir], `the layout "${String(layout)}" is unknown`);
  }
}
