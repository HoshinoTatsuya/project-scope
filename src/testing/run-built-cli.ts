import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import type { CliRun } from './cli-run.type';

/**
 * Runs the BUILT bin (`dist/cli/project-scope.js`) as a child process — no shell, an explicit
 * environment (only `PATH` and what the test gives), its own directory — and checks, on EVERY run,
 * that none of `secrets` is in stdout, stderr or any file left in `cwd`: the leak check covers every
 * path the suite exercises. A missing or stale build is a failure, not a skip.
 * `onStderr` sees the stderr text so far and may signal the process.
 */
export const runBuiltCli = async (
  args: readonly string[],
  options: {
    readonly env: Readonly<Record<string, string>>;
    readonly cwd: string;
    readonly secrets: readonly string[];
    readonly onStderr?: (text: string, kill: (signal: NodeJS.Signals) => void) => void;
  },
): Promise<CliRun> => {
  const ROOT = join(__dirname, '..', '..');
  const BIN = join(ROOT, 'dist', 'cli', 'project-scope.js');
  const built = statSync(BIN, { throwIfNoEntry: false });
  if (built === undefined) {
    throw new Error(`${BIN} is missing: run pnpm build (pnpm test builds first)`);
  }
  const newest = (dir: string): number =>
    Math.max(
      0,
      ...readdirSync(dir, { withFileTypes: true }).map((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          return entry.name === 'testing' ? 0 : newest(path);
        }
        return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? statSync(path).mtimeMs : 0;
      }),
    );
  if (newest(join(ROOT, 'src')) > built.mtimeMs) {
    throw new Error(`${BIN} is older than the sources: run pnpm build (pnpm test builds first)`);
  }
  const child = spawn(process.execPath, [BIN, ...args], {
    cwd: options.cwd,
    env: { PATH: process.env.PATH ?? '', ...options.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
    options.onStderr?.(stderr, (signal) => child.kill(signal));
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`the CLI did not exit within 60 s: ${args.join(' ')}\n${stderr}`));
    }, 60_000);
    child.on('error', reject);
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });
  const files: Record<string, string> = {};
  for (const entry of readdirSync(options.cwd, { withFileTypes: true })) {
    if (entry.isFile()) {
      files[entry.name] = readFileSync(join(options.cwd, entry.name), 'utf8');
    }
  }
  for (const secret of options.secrets) {
    for (const [where, text] of [['stdout', stdout], ['stderr', stderr], ...Object.entries(files)] as const) {
      if (secret !== '' && text.includes(secret)) {
        throw new Error(`the secret leaked into ${where} of: project-scope ${args.join(' ')}`);
      }
    }
  }
  return { code, stdout, stderr, files };
};
