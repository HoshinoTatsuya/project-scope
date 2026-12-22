import { Client } from 'pg';

import { EXIT_CODE } from '../cli-kit/exit-code.constant';
import { scopeConfig } from '../scope/scope-config';
import type { CliFixture } from '../testing/cli-fixture.type';
import { createCliFixture } from '../testing/create-cli-fixture';
import { describeDb } from '../testing/describe-db';
import { runProjectScopeCli } from './run-project-scope-cli';

/**
 * The runner in this process over a real server whose answers the test can hold back: a server that stops answering
 * after the check, or while closing, must not keep the verdict from being printed.
 */
describeDb('runProjectScopeCli with a server that stops answering [PG_TEST_URL required]', () => {
  let fixture: CliFixture;
  beforeAll(async () => {
    fixture = await createCliFixture();
  }, 60_000);
  afterAll(async () => {
    await fixture?.drop();
  });

  const never = new Promise<never>(() => undefined);
  const run = async (
    args: readonly string[],
    held: { readonly query?: RegExp; readonly close?: boolean; readonly signalOn?: RegExp },
  ) => {
    const written = { stdout: '', stderr: '' };
    const destroyed: string[] = [];
    let signal: (name: string) => void = () => undefined;
    const code = await runProjectScopeCli(['check', '--config', 'scope.json', '--json', ...args], {
      env: { DATABASE_URL: fixture.url(fixture.roles.fixedApp, fixture.databases.fixed) },
      cwd: '/',
      toolVersion: '0.0.0',
      stdout: (text) => {
        written.stdout += text;
      },
      stderr: (text) => {
        written.stderr += text;
      },
      readFile: () => Buffer.from(JSON.stringify(scopeConfig(fixture.scopes.fixed))),
      driverProblem: () => null,
      describe: (settings) => settings.display,
      connect: async (settings) => {
        const client = new Client({ connectionString: settings.connectionString });
        client.on('error', () => undefined);
        await client.connect();
        return {
          session: {
            query: (text, values) => {
              if (held.signalOn?.test(text) === true) {
                signal('SIGTERM');
              }
              return held.query?.test(text) === true
                ? never
                : (client.query(text, [...values]) as unknown as Promise<{
                    rows: Record<string, unknown>[];
                  }>);
            },
          },
          close: () => (held.close === true ? never : client.end()),
          destroy: () => {
            destroyed.push('destroyed');
            void client.end().catch(() => undefined);
          },
        };
      },
      onSignal: (handler) => {
        signal = handler;
        return () => undefined;
      },
      now: () => new Date(),
    });
    return { code, destroyed, stderr: written.stderr, report: JSON.parse(written.stdout) };
  };
  const OWNERS = /WHERE pg_has_role\(current_user, c\.relowner/;

  it('the twin: a server that answers — ready', async () => {
    const { code, report } = await run([], {});
    expect([code, report.outcome, report.problems]).toEqual([EXIT_CODE.ok, 'ready', []]);
  });

  it('the owners are not read within the ceiling: a warning on stderr; with --fail-on-warnings not a pass', async () => {
    const lenient = await run(['--timeout-ms', '1000'], { query: OWNERS });
    expect([lenient.code, lenient.report.outcome]).toEqual([EXIT_CODE.ok, 'ready']);
    expect(lenient.stderr).toMatch(/the table owners were not read: no answer within \d+ ms/);
    expect(lenient.destroyed).toHaveLength(1);
    const strict = await run(['--timeout-ms', '1000', '--fail-on-warnings'], { query: OWNERS });
    expect([strict.code, strict.report.outcome, strict.report.problems[0]?.code]).toEqual([
      EXIT_CODE.undetermined,
      'undetermined',
      'undetermined',
    ]);
  });

  it('a close that never ends: the verdict is printed, the socket destroyed', async () => {
    const { code, report, destroyed } = await run([], { close: true });
    expect([code, report.outcome, destroyed.length]).toEqual([EXIT_CODE.ok, 'ready', 1]);
  });

  it('a signal while the owners are read: interrupted at once, not after the ceiling', async () => {
    // With the ceiling of ten minutes this test would time out.
    const { code, report } = await run(['--timeout-ms', '600000'], { query: OWNERS, signalOn: OWNERS });
    expect([code, report.outcome, report.signal]).toEqual([EXIT_CODE.interrupted, 'interrupted', 'SIGTERM']);
  });
});
