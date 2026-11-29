import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import type { MigrationLayout } from '../types/migration-layout.type';
import { readMigrationFiles } from './read-migration-files';

/**
 * The composition and the order of migrations — as in the REAL tools. The answers are recorded by
 * `scripts/layout-oracle.sh`: each fixture `src/testing/layout-oracle/<tool>/<case>`
 * is applied by the tool itself (golang-migrate, dbmate, Flyway — the versions are in
 * the answers) to Postgres, each file writes its path into a log — this way the
 * composition, the order and a refusal of the tool are visible.
 *
 * The gate must answer the same: what the tool applied — the same paths in the same
 * order; a refusal of the tool — a refusal of the gate. The gate is stricter than the tool only in
 * one thing: a migration-like file that the tool silently skips is a
 * refusal (`STRICTER`, with a reason): the gate and the database would diverge.
 */
interface ToolAnswer {
  tool: MigrationLayout;
  version: string;
  case: string;
  exitCode: number;
  applied: string[];
  failure: string | null;
}

const ORACLE = join(__dirname, '..', 'testing', 'layout-oracle');
const ANSWERS = JSON.parse(readFileSync(join(ORACLE, 'answers.json'), 'utf8')) as ToolAnswer[];

/**
 * The cases where the gate is stricter than the tool: the tool silently skips a file
 * that looks like a migration (or, like a Flyway callback, executes a file outside the model of
 * the gate), and the gate refuses and names this file.
 */
const STRICTER: Readonly<Record<string, string>> = {
  'golang-migrate/subdirectory': 'a migration file in a subdirectory is not applied',
  'golang-migrate/uppercase-direction': '.UP. is not a direction for the tool, the file is not applied',
  'golang-migrate/prefix-junk': 'the name does not start with a number — not applied',
  'golang-migrate/huge-version': 'the number is greater than uint64 — the tool silently skips the file',
  'dbmate/subdirectory': 'a migration file in a subdirectory is not applied',
  'dbmate/extension': 'dbmate does not read .SQL in upper case',
  'dbmate/prefix-junk': 'the name does not start with a number — not applied',
  'flyway/lowercase-prefix': 'Flyway does not read a lower-case v prefix',
  'flyway/prefix-junk': 'the name does not start with the V prefix — not applied',
  'flyway/callback': 'the afterMigrate.sql callback runs after the migrations, the gate does not model it',
};

/** All files of the fixture (paths with `/`). */
const filesOf = (dir: string, prefix = ''): string[] =>
  readdirSync(dir)
    .sort()
    .flatMap((name) =>
      statSync(join(dir, name)).isDirectory()
        ? filesOf(join(dir, name), `${prefix}${name}/`)
        : [`${prefix}${name}`],
    );

describe('readMigrationFiles against the answers of the real tools', () => {
  it('there are answers for each tool and each fixture, the tool versions are recorded', () => {
    const recorded = new Set(ANSWERS.map((answer) => `${answer.tool}/${answer.case}`));
    const fixtures = ['golang-migrate', 'dbmate', 'flyway'].flatMap((tool) =>
      readdirSync(join(ORACLE, tool)).map((name) => `${tool}/${name}`),
    );
    expect(fixtures.length).toBeGreaterThanOrEqual(30);
    expect([...recorded].sort()).toEqual([...fixtures].sort());
    expect(new Set(ANSWERS.map((answer) => answer.tool))).toEqual(
      new Set(['golang-migrate', 'dbmate', 'flyway']),
    );
    expect(ANSWERS.every((answer) => answer.version.length > 0)).toBe(true);
    // The sample did not degenerate: there are applied ones, tool refusals and strict cases.
    expect(ANSWERS.filter((answer) => answer.exitCode !== 0).length).toBeGreaterThanOrEqual(5);
    expect(Object.keys(STRICTER).every((key) => recorded.has(key))).toBe(true);
  });

  it.each(ANSWERS.map((answer) => [`${answer.tool}/${answer.case}`, answer] as const))(
    '%s',
    (key, answer) => {
      const dir = join(ORACLE, answer.tool, answer.case);
      let gate: string[] | Error;
      try {
        gate = readMigrationFiles(dir, answer.tool).map((file) => file.name);
      } catch (error) {
        gate = error as Error;
      }
      if (answer.exitCode !== 0) {
        // The tool refused — the gate too.
        expect(gate).toBeInstanceOf(Error);
      } else if (Object.hasOwn(STRICTER, key)) {
        // The gate is stricter: the refusal names the file that the tool skipped (or the callback that it executed).
        expect(gate).toBeInstanceOf(Error);
        const named = filesOf(dir).filter(
          (path) => !answer.applied.includes(path) || /^(?:before|after)[A-Za-z]*\.sql$/.test(path),
        );
        expect(named.some((path) => (gate as Error).message.includes(path))).toBe(true);
      } else {
        expect(gate).toEqual(answer.applied);
      }
    },
  );
});
