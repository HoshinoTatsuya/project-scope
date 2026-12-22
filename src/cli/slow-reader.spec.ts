import { spawn } from 'node:child_process';
import { join } from 'node:path';

/** Needs the build (dist/). A reader that starts after 3 s must get the whole document. */
describe('the bin and a slow reader', () => {
  it('writes the whole output before the process ends', async () => {
    const tables = Array.from({ length: 400 }, (_, index) => [
      '--table',
      `tenant_table_number_${index}`,
    ]).flat();
    const child = spawn(process.execPath, [
      join(__dirname, '..', '..', 'dist', 'cli', 'project-scope.js'),
      ...['policies', '--setting', 'app.tenant_id', '--column', 'tenant_id', '--column-type', 'uuid'],
      ...tables,
    ]);
    const exited = new Promise<number | null>((resolve) => child.once('close', resolve));
    await new Promise((resolve) => setTimeout(resolve, 4_500));
    let text = '';
    child.stdout.on('data', (chunk: Buffer) => {
      text += chunk.toString('utf8');
    });
    expect(await exited).toBe(0);
    expect(text).toContain('REVOKE TRUNCATE ON "tenant_table_number_399"');
  });
});
