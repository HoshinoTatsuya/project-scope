import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The exports map is the API boundary: a dist file outside it is unavailable to the consumer.
 * Each entry leads to an existing source module, typesVersions mirrors
 * the subpaths for moduleResolution node10 (it does not read exports), and the root entry
 * equals main/types for those who read only them.
 */
const ROOT = join(__dirname, '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  main: string;
  types: string;
  exports: Record<string, string | Conditions | { import: Conditions; require: Conditions }>;
  typesVersions?: Record<string, Record<string, string[]>>;
};
const SUBPATHS: readonly string[] = ['check', 'drizzle', 'gate', 'gate/jest'];
/** Data files exported as they are (no module behind them). */
const FILES: readonly string[] = ['./schema/report.v1.json'];

interface Conditions {
  types: string;
  default: string;
}

/** The conditions of an entry: one set (`types`/`default`) or separate ones for import (`.d.mts`) and require (`.d.ts`). */
const conditionsOf = (target: unknown): Conditions[] => {
  if (typeof target !== 'object' || target === null) {
    throw new Error(`an entry without conditions: ${String(target)}`);
  }
  const record = target as Record<string, Conditions>;
  return 'import' in record
    ? [record.import as Conditions, record.require as Conditions]
    : [target as Conditions];
};

describe('the package exports map', () => {
  it('the entries are exactly the root, the declared subpaths and package.json', () => {
    expect(Object.keys(manifest.exports).sort()).toEqual(
      ['.', './package.json', ...FILES, ...SUBPATHS.map((name) => `./${name}`)].sort(),
    );
  });

  it('each entry leads to an existing source module; the root equals main/types', () => {
    const targets = Object.entries(manifest.exports).filter(
      ([key]) => key !== './package.json' && !FILES.includes(key),
    );
    for (const [, target] of targets) {
      for (const conditions of conditionsOf(target)) {
        expect(conditions.types.replace(/\.d\.m?ts$/, '')).toBe(conditions.default.replace(/\.js$/, ''));
        expect(
          existsSync(join(ROOT, conditions.default.replace(/^\.\/dist\//, 'src/').replace(/\.js$/, '.ts'))),
        ).toBe(true);
      }
    }
    const root = conditionsOf(manifest.exports['.']);
    expect(root[root.length - 1]).toEqual({ types: manifest.types, default: manifest.main });
    expect(targets.length).toBe(1 + SUBPATHS.length);
  });

  it('the exported data files exist and are in "files"; the bin is built from an existing source', () => {
    const files = (manifest as unknown as { files: string[] }).files;
    for (const key of FILES) {
      const target = manifest.exports[key] as string;
      expect(existsSync(join(ROOT, target))).toBe(true);
      expect(files.some((entry) => target.replace(/^\.\//, '').startsWith(entry))).toBe(true);
    }
    const bin = (manifest as unknown as { bin: Record<string, string> }).bin;
    expect(Object.keys(bin)).toEqual(['project-scope']);
    expect(
      existsSync(
        join(ROOT, (bin['project-scope'] as string).replace(/^\.\/dist\//, 'src/').replace(/\.js$/, '.ts')),
      ),
    ).toBe(true);
  });

  it('typesVersions mirrors the subpaths', () => {
    const mirrored = manifest.typesVersions?.['*'] ?? {};
    expect(Object.keys(mirrored).sort()).toEqual([...SUBPATHS].sort());
    for (const name of SUBPATHS) {
      const conditions = conditionsOf(manifest.exports[`./${name}`]);
      expect(mirrored[name]).toEqual([conditions[conditions.length - 1]?.types]);
    }
  });
});
