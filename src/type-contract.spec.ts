import { join } from 'node:path';

import ts from 'typescript';

/**
 * The type contract of the public API: `src/testing/type-contract/usage.ts` under
 * the package settings (`tsconfig.json`: strict, exactOptionalPropertyTypes)
 * compiles without errors. The `@ts-expect-error` lines in it are what the types
 * must reject: if a type suddenly lets something through (a number for a uuid scope,
 * `resetSession: false`), the compiler answers TS2578 and the spec goes red.
 */
describe('the type contract of the public API', () => {
  it('usage.ts compiles without errors: the forbidden is rejected by the types, the needed is exported', () => {
    const root = join(__dirname, '..');
    const config = ts.readConfigFile(join(root, 'tsconfig.json'), (path) => ts.sys.readFile(path));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    const file = join(__dirname, 'testing', 'type-contract', 'usage.ts');
    const program = ts.createProgram([file], { ...parsed.options, noEmit: true });
    const diagnostics = ts
      .getPreEmitDiagnostics(program)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    expect(diagnostics).toEqual([]);
    // The sample did not degenerate: the file is in the program, it has the forbidding lines.
    const source = program.getSourceFile(file);
    expect(source?.text.match(/@ts-expect-error/g)?.length).toBeGreaterThanOrEqual(4);
  }, 60_000);
});
