import { readFileSync } from 'node:fs';
import { checkScopeCatalog, EXIT_CODE, readScopeConfig } from '@hoshinotatsuya/project-scope/check';
import { Client } from 'pg';

// The check from your own code, whatever ORM writes the queries: ONE connection as the application role, in
// autocommit. A node-postgres Client fits as is; another driver needs query(text, values) → { rows }.
export const checkIsolation = async (url: string): Promise<number> => {
  const scope = readScopeConfig(readFileSync('scope.json', 'utf8'));
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const report = await checkScopeCatalog(client, scope, { timeoutMs: 30_000 });
    for (const problem of report.problems) {
      console.error(`[${problem.code}] ${problem.table ?? '(session)'}: ${problem.detail}`);
    }
    if (report.problems.length === 0) {
      return EXIT_CODE.ok;
    }
    const onlyUndetermined = report.problems.every((problem) => problem.code === 'undetermined');
    return onlyUndetermined ? EXIT_CODE.undetermined : EXIT_CODE.findings;
  } finally {
    await client.end();
  }
};
