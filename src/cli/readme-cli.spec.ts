import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { EXIT_CODE } from '../cli-kit/exit-code.constant';
import { CHECK_FLAGS } from './check-flags.constant';
import { PROJECT_SCOPE_HELP } from './project-scope-help.constant';

const ROOT = join(__dirname, '..', '..');

/**
 * What the READMEs and the CI examples say about the CLI is checked against the code: the help blocks
 * are the `--help` texts, the exit-code table is `EXIT_CODE` (and the codes the report schema allows),
 * and every flag an example passes to `project-scope` exists.
 */
describe('the CLI as the READMEs and examples describe it', () => {
  const readmes = ['README.md', 'README.ru.md'].map(
    (name) => [name, readFileSync(join(ROOT, name), 'utf8')] as const,
  );

  it.each(readmes)('%s: the help block is the --help text of check', (_name, text) => {
    const lines = text.split('\n');
    const marker = lines.indexOf('<!-- help: check -->');
    expect(marker).toBeGreaterThan(0);
    expect(lines[marker + 1]).toBe('```text');
    const end = lines.indexOf('```', marker + 2);
    expect(lines.slice(marker + 2, end).join('\n')).toBe(PROJECT_SCOPE_HELP.check.trimEnd());
  });

  it.each(readmes)(
    '%s: the exit-code table is EXIT_CODE and the codes of the report schema',
    (_name, text) => {
      const table = /<!-- exit-codes -->\n([\s\S]*?)<!-- \/exit-codes -->/.exec(text)?.[1] ?? '';
      const rows = [...table.matchAll(/^\| (\d+) \| `([a-zA-Z]+)` \|/gm)].map((match) => [
        Number(match[1]),
        match[2] as string,
      ]);
      expect(rows.length).toBeGreaterThanOrEqual(7);
      for (const [code, name] of rows) {
        expect(EXIT_CODE[name as keyof typeof EXIT_CODE]).toBe(code);
      }
      const schema = JSON.parse(
        readFileSync(join(ROOT, 'schema', 'project-scope-report.v1.schema.json'), 'utf8'),
      ) as { properties: { exitCode: { enum: number[] } } };
      expect(rows.map(([code]) => code).sort()).toEqual([...schema.properties.exitCode.enum].sort());
    },
  );

  it('every flag the CI examples pass to project-scope exists', () => {
    const known = new Set([...CHECK_FLAGS.strings, ...CHECK_FLAGS.lists, ...CHECK_FLAGS.flags]);
    const files = readdirSync(join(ROOT, 'examples', 'ci')).filter((name) => name.endsWith('.yml'));
    expect(files.length).toBeGreaterThan(0);
    let seen = 0;
    for (const file of files) {
      const text = readFileSync(join(ROOT, 'examples', 'ci', file), 'utf8');
      for (const command of text.matchAll(
        /project-scope(?:@[\d.]+)? check([\s\S]*?)\n\s+(?:env:|with:|- )/g,
      )) {
        for (const flag of (command[1] ?? '').matchAll(/--([a-z-]+)/g)) {
          seen += 1;
          expect(known.has(flag[1] as string)).toBe(true);
        }
      }
    }
    expect(seen).toBeGreaterThanOrEqual(3);
  });
});
