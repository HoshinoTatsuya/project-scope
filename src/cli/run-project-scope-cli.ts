import { resolve } from 'node:path';

import type { AtomicFile } from '../cli-kit/atomic-file.type';
import type { CliArgs } from '../cli-kit/cli-args.type';
import { CliUsageError } from '../cli-kit/cli-usage.error';
import { connectWithDeadline } from '../cli-kit/connect-with-deadline';
import { connectionFromEnv } from '../cli-kit/connection-from-env';
import type { ConnectionSettings } from '../cli-kit/connection-settings.type';
import { createScrubber } from '../cli-kit/create-scrubber';
import { errorText } from '../cli-kit/error-text';
import { EXIT_CODE } from '../cli-kit/exit-code.constant';
import { logLine } from '../cli-kit/log-line';
import { openAtomicFile } from '../cli-kit/open-atomic-file';
import { parseMs } from '../cli-kit/parse-ms';
import { readCliArgs } from '../cli-kit/read-cli-args';
import { scrubDeep } from '../cli-kit/scrub-deep';
import { secretForms } from '../cli-kit/secret-forms';
import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import { SCOPE_READY_LIMITS } from '../constants/scope-ready-limits.constant';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { checkScopeCatalog } from '../ready/check-scope-catalog';
import { ownedScopeTables } from '../ready/owned-scope-tables';
import { CHECK_FLAGS } from './check-flags.constant';
import { checkReport } from './check-report';
import type { CheckRunState } from './check-run-state.type';
import { checkSarif } from './check-sarif';
import { checkText } from './check-text';
import type { CliSession } from './cli-session.type';
import { OWNER_WARNING_CODE } from './owner-warning-code.constant';
import type { ProjectScopeCliIo } from './project-scope-cli-io.type';
import { PROJECT_SCOPE_HELP } from './project-scope-help.constant';
import { scopeFromArgs } from './scope-from-args';
import { urlEnvNames } from './url-env-names';
import { withinCeiling } from './within-ceiling';

/**
 * `project-scope <check|policies> [options]`: the testable core of the bin; returns the exit code
 * (`EXIT_CODE`). Every text leaves through one scrubber built from the environment before anything
 * else, so no output path — usage errors, driver errors, `--debug` stacks, report files — carries the
 * password. In `json` and `sarif` formats a document is printed on every path, a usage error
 * included; in `text` the verdict goes to stdout and errors to stderr.
 */
export async function runProjectScopeCli(argv: readonly string[], io: ProjectScopeCliIo): Promise<number> {
  const scrub = createScrubber(secretForms(io.env, urlEnvNames(argv), argv));
  const lenient = (flag: string): string | undefined => {
    let found: string | undefined;
    for (let index = 0; index < argv.length; index += 1) {
      const argument = argv[index] ?? '';
      if (argument === `--${flag}`) {
        found = argv[index + 1];
      } else if (argument.startsWith(`--${flag}=`)) {
        found = argument.slice(flag.length + 3);
      }
    }
    return found !== undefined && !found.includes('://') && !found.startsWith('--') ? found : undefined;
  };
  const wanted = argv.includes('--json') ? 'json' : (lenient('format') ?? 'text');
  const format: 'text' | 'json' | 'sarif' = wanted === 'json' || wanted === 'sarif' ? wanted : 'text';
  const logFormat: 'text' | 'json' = lenient('log-format') === 'json' ? 'json' : 'text';
  const debug = argv.includes('--debug');
  const out = (text: string): void => io.stdout(scrub(text));
  const log = (level: 'info' | 'warn' | 'error', message: string): void =>
    io.stderr(logLine(logFormat, 'project-scope', level, message, io.now(), scrub));
  const state: CheckRunState = {
    command: null,
    outcome: 'usage-error',
    exitCode: EXIT_CODE.usage,
    startedAt: io.now(),
    finishedAt: io.now(),
    connection: null,
    error: null,
    scope: null,
    configPath: null,
    configText: null,
    sourceRoot: io.cwd,
    checkedAs: null,
    serverVersionNum: null,
    problems: [],
    warnings: [],
    signal: null,
  };
  const files: { json?: AtomicFile; sarif?: AtomicFile } = {};
  // One document per run: a report file that fails to be written after the verdict is an error line (below), not
  // a throw that the failure path would answer with a second document.
  const finish = (): number => {
    state.finishedAt = io.now();
    // Every string is scrubbed BEFORE serialisation: JSON escapes `"` and `\` inside a secret.
    const json = `${JSON.stringify(scrubDeep(checkReport(state, io.toolVersion), scrub), null, 2)}\n`;
    const sarif = `${JSON.stringify(scrubDeep(checkSarif(state, io.toolVersion), scrub), null, 2)}\n`;
    if (format === 'json') {
      out(json);
    } else if (format === 'sarif') {
      out(sarif);
    } else if (state.error === null && state.command === 'check') {
      out(checkText(state));
    }
    if (state.error !== null) {
      log('error', state.error.message);
    }
    for (const [flag, file, content] of [
      ['--json-file', files.json, json],
      ['--sarif-file', files.sarif, sarif],
    ] as const) {
      try {
        file?.write(content);
      } catch (error) {
        // The verdict stands: the exit code stays the run's, stderr says the file is missing.
        log('error', `${flag} ${file?.path ?? ''}: the report was not written (${errorText(error, false)})`);
      }
    }
    return state.exitCode;
  };
  const usage = (message: string): number => {
    state.outcome = 'usage-error';
    state.exitCode = EXIT_CODE.usage;
    state.error = {
      code: 'usage',
      reason: null,
      message: scrub(message),
      sqlState: null,
      detail: null,
      hint: null,
      attempts: null,
    };
    return finish();
  };
  const sessions: CliSession[] = [];
  let signalCount = 0;
  const controller = new AbortController();
  const unsubscribe = io.onSignal((signal) => {
    signalCount += 1;
    state.signal ??= signal;
    if (signalCount === 1) {
      log('warn', `${signal}: stopping the check (send the signal again to drop the connection at once)`);
      controller.abort();
    } else {
      for (const held of sessions) {
        held.destroy();
      }
    }
  });
  try {
    try {
      const jsonFile = lenient('json-file');
      const sarifFile = lenient('sarif-file');
      if (
        jsonFile !== undefined &&
        sarifFile !== undefined &&
        resolve(io.cwd, jsonFile) === resolve(io.cwd, sarifFile)
      ) {
        throw new CliUsageError('--json-file and --sarif-file name the same file');
      }
      if (jsonFile !== undefined) {
        files.json = openAtomicFile(resolve(io.cwd, jsonFile), '--json-file');
      }
      if (sarifFile !== undefined) {
        files.sarif = openAtomicFile(resolve(io.cwd, sarifFile), '--sarif-file');
      }
      if (argv.length === 0) {
        io.stderr(PROJECT_SCOPE_HELP.main);
        return EXIT_CODE.usage;
      }
      // The command is the first positional once the values of all known flags are consumed.
      const command = readCliArgs(argv, {
        strings: CHECK_FLAGS.strings,
        lists: [...CHECK_FLAGS.lists, 'only-table'],
        flags: [...CHECK_FLAGS.flags, 'version', 'maintenance-only'],
        maxPositionals: 1,
      }).positionals[0];
      if (argv.includes('--help') && command === undefined) {
        out(PROJECT_SCOPE_HELP.main);
        return EXIT_CODE.ok;
      }
      if (argv.includes('--version') && command === undefined) {
        out(`project-scope ${io.toolVersion}\n`);
        return EXIT_CODE.ok;
      }
      if (command === 'policies') {
        state.command = 'policies';
        const args = readCliArgs(argv, {
          strings: ['config', 'setting', 'column', 'column-type', 'maintenance-role'],
          lists: ['table', 'only-table'],
          flags: ['help', 'maintenance-only'],
          maxPositionals: 1,
        });
        if (args.flags.has('help')) {
          out(PROJECT_SCOPE_HELP.policies);
          return EXIT_CODE.ok;
        }
        if (format !== 'text' || files.json !== undefined || files.sarif !== undefined) {
          throw new CliUsageError(
            'policies prints SQL only: --format, --json-file and --sarif-file belong to check',
          );
        }
        const input = scopeFromArgs(args, io.cwd, io.readFile);
        const only = args.lists['only-table'];
        try {
          out(
            scopePolicySql(input.scope, {
              ...(only === undefined ? {} : { tables: only }),
              ...(args.flags.has('maintenance-only') ? { policies: 'maintenance' } : {}),
            }),
          );
        } catch (error) {
          throw new CliUsageError(error instanceof Error ? error.message : String(error));
        }
        return EXIT_CODE.ok;
      }
      if (command !== 'check') {
        throw new CliUsageError('the command must be check or policies (project-scope --help)');
      }
      state.command = 'check';
      const args: CliArgs = readCliArgs(argv, CHECK_FLAGS);
      if (args.flags.has('help')) {
        out(PROJECT_SCOPE_HELP.check);
        return EXIT_CODE.ok;
      }
      for (const [flag, allowed] of [
        ['format', ['text', 'json', 'sarif']],
        ['log-format', ['text', 'json']],
      ] as const) {
        const value = args.strings[flag];
        if (value !== undefined && !(allowed as readonly string[]).includes(value)) {
          throw new CliUsageError(`--${flag} takes ${allowed.join(', ')}`);
        }
      }
      const input = scopeFromArgs(args, io.cwd, io.readFile);
      state.scope = input.scope;
      state.configPath = input.configPath;
      state.configText = input.configText;
      state.sourceRoot = resolve(io.cwd, args.strings['source-root'] ?? '.');
      let main: ConnectionSettings = connectionFromEnv(io.env, {
        urlEnv: args.strings['url-env'],
        pgEnv: args.flags.has('pg-env'),
      });
      const referenceEnv = args.strings['reference-url-env'];
      let reference =
        referenceEnv === undefined ? undefined : connectionFromEnv(io.env, { urlEnv: referenceEnv });
      const connectTimeoutMs = parseMs(
        '--connect-timeout-ms',
        args.strings['connect-timeout-ms'] ?? '60000',
        1,
        SCOPE_READY_LIMITS.MAX_TIMEOUT_MS,
      );
      const timeoutMs = parseMs(
        '--timeout-ms',
        args.strings['timeout-ms'] ?? String(SCOPE_READY_LIMITS.DEFAULT_TIMEOUT_MS),
        1,
        SCOPE_READY_LIMITS.MAX_TIMEOUT_MS,
      );
      const driver = io.driverProblem();
      if (driver !== null) {
        throw new CliUsageError(driver);
      }
      main = { ...main, display: io.describe(main) };
      if (reference !== undefined) {
        reference = { ...reference, display: io.describe(reference) };
      }
      state.connection = main.display;
      const open = async (settings: ConnectionSettings, role: string): Promise<CliSession | number> => {
        const where = `${settings.display.host ?? 'localhost'}:${String(settings.display.port ?? 5432)}/${settings.display.database ?? ''}`;
        log(
          'info',
          `connecting to ${where} as ${settings.display.user ?? '(default user)'} (${role}, ${settings.display.source})`,
        );
        const attempt = (attemptMs: number): Promise<CliSession> =>
          io.connect(settings, attemptMs, controller.signal);
        const connected = await connectWithDeadline(attempt, {
          deadlineMs: connectTimeoutMs,
          signal: controller.signal,
          onRetry: (reason, attempt) =>
            log('warn', `connect attempt ${attempt} failed (${reason}); retrying`),
        });
        if (connected.ok) {
          sessions.push(connected.value);
          log('info', `connected (${role}, attempt ${connected.attempts})`);
          return connected.value;
        }
        const fields =
          typeof connected.error === 'object' && connected.error !== null
            ? (connected.error as Record<string, unknown>)
            : {};
        const text = (value: unknown): string | null =>
          typeof value === 'string' && value !== '' ? value : null;
        state.outcome = connected.interrupted ? 'interrupted' : 'connect-failed';
        state.exitCode = connected.interrupted ? EXIT_CODE.interrupted : EXIT_CODE.connect;
        state.error = {
          code: connected.interrupted ? 'interrupted' : 'connect',
          reason: connected.failure.reason,
          message: scrub(
            `cannot connect to ${where} (${role}): ${errorText(connected.error, debug)}${connected.failure.hint === null ? '' : `\nhint: ${connected.failure.hint}`}`,
          ),
          sqlState: /^[0-9A-Z]{5}$/.test(String(fields.code)) ? String(fields.code) : null,
          detail: text(fields.detail) === null ? null : scrub(text(fields.detail) as string),
          hint: connected.failure.hint,
          attempts: connected.attempts,
        };
        return state.exitCode;
      };
      const session = await open(main, 'checked role');
      if (typeof session === 'number') {
        return finish();
      }
      let referenceSession: CliSession | undefined;
      if (reference !== undefined) {
        const opened = await open(reference, 'policy reference');
        if (typeof opened === 'number') {
          state.connection = main.display;
          return finish();
        }
        referenceSession = opened;
      }
      const checkStarted = performance.now();
      const report = await checkScopeCatalog(session.session, input.scope, {
        timeoutMs,
        singleConnection: true,
        signal: controller.signal,
        ...(referenceSession === undefined ? {} : { referenceSession: referenceSession.session }),
      });
      state.checkedAs = report.checkedAs;
      state.serverVersionNum = report.serverVersionNum;
      state.problems = report.problems;
      let sessionUnusable = report.sessionUnusable;
      if (!sessionUnusable && state.signal === null && report.checkedAs !== null) {
        try {
          // The rest of --timeout-ms, and at least a second: a check that has just finished should not lose its warnings.
          const owned = await withinCeiling(
            ownedScopeTables(session.session, input.scope),
            Math.max(1_000, Math.ceil(timeoutMs - (performance.now() - checkStarted))),
            controller.signal,
          );
          state.warnings = owned.map((table) => ({
            code: OWNER_WARNING_CODE,
            table,
            detail: `the checked role ${report.checkedAs?.currentUser ?? ''} owns this table or is a member of its owner: FORCE applies the policies to it now, but it can switch them off with one statement (ALTER TABLE … NO FORCE ROW LEVEL SECURITY, DROP POLICY) — give the tables to a migration role (ALTER TABLE … OWNER TO …)`,
          }));
        } catch (error) {
          sessionUnusable = true;
          const detail = `the table owners were not read: ${errorText(error, debug)}`;
          log('warn', detail);
          if (args.flags.has('fail-on-warnings')) {
            // Asked to fail on a warning, and whether there is one is not known: not a pass.
            state.problems = [...state.problems, { code: SCOPE_PROBLEM.undetermined, table: null, detail }];
          }
        }
      }
      if (report.checkedAs !== null) {
        log('info', `checked as ${report.checkedAs.currentUser} (login ${report.checkedAs.sessionUser})`);
      }
      const interruptedBy = state.signal;
      // The verdict is known: a server that stopped answering must not keep it from being printed.
      await Promise.all(
        sessions.splice(0).map(async (held) => {
          if (!sessionUnusable) {
            await withinCeiling(held.close(), 1_000, controller.signal).catch(() => undefined);
          }
          held.destroy();
        }),
      );
      if (interruptedBy !== null) {
        state.outcome = 'interrupted';
        state.exitCode = EXIT_CODE.interrupted;
        state.error = {
          code: 'interrupted',
          reason: null,
          message: `interrupted by ${interruptedBy}: the check did not finish`,
          sqlState: null,
          detail: null,
          hint: null,
          attempts: null,
        };
      } else if (
        state.problems.length === 0 &&
        (state.warnings.length === 0 || !args.flags.has('fail-on-warnings'))
      ) {
        state.outcome = 'ready';
        state.exitCode = EXIT_CODE.ok;
      } else if (state.problems.length === 0) {
        state.outcome = 'not-ready';
        state.exitCode = EXIT_CODE.findings;
      } else if (state.problems.some((problem) => problem.code !== SCOPE_PROBLEM.undetermined)) {
        state.outcome = 'not-ready';
        state.exitCode = EXIT_CODE.findings;
      } else {
        state.outcome = 'undetermined';
        state.exitCode = EXIT_CODE.undetermined;
      }
      return finish();
    } catch (error) {
      if (error instanceof CliUsageError) {
        return usage(error.message);
      }
      state.outcome = 'internal-error';
      state.exitCode = EXIT_CODE.internal;
      state.error = {
        code: 'internal',
        reason: null,
        message: scrub(`internal error: ${errorText(error, debug)}`),
        sqlState: null,
        detail: null,
        hint: null,
        attempts: null,
      };
      return finish();
    }
  } finally {
    unsubscribe();
    for (const held of sessions) {
      held.destroy();
    }
    files.json?.discard();
    files.sarif?.discard();
  }
}
