import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * The package entries that load outside jest (a service, a CLI, vitest) do not pull
 * `@jest/globals`: importing it outside the jest runner fails at module load.
 * The gate harness for jest is only at its own entry `/gate/jest`.
 *
 * The walk goes over the relative imports of the sources from the entry file.
 */
const SRC = __dirname;
const IMPORT = /(?:^|\n)\s*(?:(?:import|export)\b[^'"]*?from\s+|require\()['"]([^'"]+)['"]/g;

const packagesReachedFrom = (entry: string): { files: number; packages: Set<string> } => {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) {
      return;
    }
    seen.add(file);
    for (const match of readFileSync(file, 'utf8').matchAll(IMPORT)) {
      const specifier = match[1] as string;
      if (specifier.startsWith('.')) {
        visit(`${resolve(dirname(file), specifier)}.ts`);
      } else {
        packages.add(specifier);
      }
    }
  };
  visit(join(SRC, entry));
  return { files: seen.size, packages };
};

describe('package entries outside jest', () => {
  it.each(['index.ts', 'check.ts', 'drizzle.ts', 'gate.ts'])('%s does not pull @jest/globals', (entry) => {
    const reached = packagesReachedFrom(entry);
    expect(reached.files).toBeGreaterThan(1);
    expect([...reached.packages].filter((name) => name === '@jest/globals' || name === 'jest')).toEqual([]);
  });

  it('/check reaches no package at all (only node: built-ins): Prisma, Kysely and non-Node users need nothing else', () => {
    const reached = packagesReachedFrom('check.ts');
    expect(reached.files).toBeGreaterThan(10);
    expect([...reached.packages].filter((name) => !name.startsWith('node:'))).toEqual([]);
  });

  it('the CLI reaches pg and no other package: npx installs no drizzle-orm and no pg-runtime for it', () => {
    const reached = packagesReachedFrom('cli/project-scope.ts');
    expect(reached.files).toBeGreaterThan(20);
    expect([...reached.packages].filter((name) => !name.startsWith('node:'))).toEqual(['pg']);
  });

  it('the sample did not degenerate: /gate/jest pulls @jest/globals, /gate pulls drizzle-orm', () => {
    expect(packagesReachedFrom('gate-jest.ts').packages.has('@jest/globals')).toBe(true);
    expect(packagesReachedFrom('gate.ts').packages.has('drizzle-orm')).toBe(true);
  });
});
