import { inspect } from 'node:util';

import { classifyConnectError } from './classify-connect-error';
import { CliUsageError } from './cli-usage.error';
import { connectWithDeadline } from './connect-with-deadline';
import { connectionFromEnv } from './connection-from-env';
import { createScrubber } from './create-scrubber';
import { errorText } from './error-text';
import { EXIT_CODE } from './exit-code.constant';
import { logLine } from './log-line';
import { looksLikeConnectionString } from './looks-like-connection-string';
import { nodeVersionProblem } from './node-version-problem';
import { parseMs } from './parse-ms';
import { readCliArgs } from './read-cli-args';
import { secretForms } from './secret-forms';

const TOKEN = 'Sekr3tT0ken';
const PASSWORD = `P:/?#[]@!$&'()*+,;=%-${TOKEN}`;
const URL_WITH_PASSWORD = `postgres://app:${encodeURIComponent(PASSWORD)}@db.internal:5432/app?sslmode=verify-full`;

/** The shared CLI conventions, without a database: every vector here is also a rule the README states. */
describe('cli-kit', () => {
  it('the exit codes: distinct, below 126, 1 is not findings, frozen', () => {
    const codes = Object.values(EXIT_CODE);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.every((code) => code >= 0 && code < 126)).toBe(true);
    expect([EXIT_CODE.internal, EXIT_CODE.findings]).toEqual([1, 10]);
    expect(Object.isFrozen(EXIT_CODE)).toBe(true);
  });

  it('the scrubber removes the password in every form a report or a driver may carry', () => {
    const scrub = createScrubber(
      secretForms({ DATABASE_URL: URL_WITH_PASSWORD, PGPASSWORD: 'other-Secret-9' }, ['DATABASE_URL'], []),
    );
    const texts = [
      PASSWORD,
      encodeURIComponent(PASSWORD),
      new URL(URL_WITH_PASSWORD).password,
      JSON.stringify({ message: PASSWORD }),
      URL_WITH_PASSWORD,
      'other-Secret-9',
    ];
    for (const text of texts) {
      expect(scrub(`before ${text} after`)).not.toMatch(new RegExp(`${TOKEN}|other-Secret-9`));
    }
    expect(scrub('host db.internal user app')).toBe('host db.internal user app');
  });

  it('query-string passwords and a password-less URL', () => {
    const url = 'postgres://app@db/app?password=Qs3cretValue&sslpassword=K3yPass';
    const scrub = createScrubber(secretForms({ DATABASE_URL: url }, ['DATABASE_URL'], []));
    expect(scrub('Qs3cretValue K3yPass')).toBe('*** ***');
    // Without a password only the URL itself (and its encoding) is a secret form; longest first.
    expect(secretForms({ DATABASE_URL: 'postgres://app@db/app' }, ['DATABASE_URL'], [])).toEqual([
      'postgres%3A%2F%2Fapp%40db%2Fapp',
      'postgres://app@db/app',
    ]);
    expect(createScrubber([''])('text')).toBe('text');
  });

  it('the connection comes from the environment and fails closed without echoing the value', () => {
    const fails = (
      env: Record<string, string>,
      options: { urlEnv?: string; pgEnv?: boolean } = {},
    ): string => {
      try {
        connectionFromEnv(env, options);
      } catch (error) {
        expect(error).toBeInstanceOf(CliUsageError);
        expect((error as Error).message).not.toContain(TOKEN);
        return (error as Error).message;
      }
      throw new Error('a refusal was expected');
    };
    expect(fails({})).toBe('DATABASE_URL is not set');
    expect(fails({ DATABASE_URL: '  ' })).toMatch(/is empty/);
    expect(fails({ DATABASE_URL: `app:${TOKEN}@db/app` })).toMatch(/must start with postgres/);
    expect(fails({ DATABASE_URL: `postgres://app:${TOKEN}@db:port/app` })).toMatch(/not a valid URL/);
    expect(fails({ DATABASE_URL: `postgres://app:5544/${TOKEN}@db/app` })).toMatch(/after the host part/);
    expect(fails({}, { urlEnv: URL_WITH_PASSWORD })).toMatch(/takes the NAME/);
    expect(fails({ PGHOST: 'db' }, { pgEnv: true })).toMatch(/PGDATABASE/);
    expect(connectionFromEnv({ DATABASE_URL: URL_WITH_PASSWORD }, {}).display).toEqual({
      host: 'db.internal',
      port: 5432,
      database: 'app',
      user: 'app',
      source: 'DATABASE_URL',
    });
    expect(
      connectionFromEnv(
        { SOCKET_URL: 'postgresql:///app?host=/var/run/postgresql', PGUSER: 'me' },
        { urlEnv: 'SOCKET_URL' },
      ).display,
    ).toEqual({ host: '/var/run/postgresql', port: 5432, database: 'app', user: 'me', source: 'SOCKET_URL' });
    // A user without a host: the driver takes the host from the query; without it there is none to take.
    const cloud = `postgres://app:p@/x?host=/cloudsql/proj:reg:inst`;
    expect(connectionFromEnv({ DATABASE_URL: cloud }, {})).toMatchObject({
      connectionString: cloud,
      display: { host: '/cloudsql/proj:reg:inst', database: 'x', user: 'app' },
    });
    expect(fails({ DATABASE_URL: `postgres://app:${TOKEN}@/x` })).toMatch(/has no host after the "@"/);
    expect(connectionFromEnv({ PGHOST: 'db', PGDATABASE: 'app' }, { pgEnv: true })).toEqual({
      connectionString: undefined,
      display: { host: 'db', port: 5432, database: 'app', user: null, source: 'pg-env' },
    });
  });

  it('a JSON log line is scrubbed BEFORE serialising: the escaped form of a quote or a backslash survives otherwise', () => {
    const password = 'Ab"Cd\\Ef9x';
    // A scrubber that knows only the raw form: the line must not depend on the JSON-escaped forms.
    const scrub = createScrubber([password]);
    const line = logLine(
      'json',
      'project-scope',
      'error',
      `database "${password}" does not exist`,
      new Date(0),
      scrub,
    );
    expect(line).not.toContain('Ef9x');
    expect(JSON.parse(line)).toEqual({
      ts: '1970-01-01T00:00:00.000Z',
      level: 'error',
      tool: 'project-scope',
      msg: 'database "***" does not exist',
    });
    expect(logLine('text', 'project-scope', 'warn', `x ${password} y`, new Date(0), scrub)).toBe(
      'project-scope: warn: x *** y\n',
    );
  });

  it('a URL error is rendered by its fields: util.inspect would carry the input with the password', () => {
    let error: unknown;
    try {
      new URL(`postgres://app:${TOKEN}@db:port/app`);
    } catch (caught) {
      error = caught;
    }
    expect(inspect(error)).toContain(TOKEN);
    expect(errorText(error)).not.toContain(TOKEN);
    const pgLike = Object.assign(new Error('password authentication failed for user "app"'), {
      code: '28P01',
      detail: 'd',
      hint: 'h',
      cause: new Error('inner'),
    });
    expect(errorText(pgLike)).toBe(
      'password authentication failed for user "app" [28P01]\n  detail: d\n  hint: h\ncaused by: inner',
    );
    expect(errorText(pgLike, true)).toMatch(/\n\s+at /);
    expect(errorText('plain')).toBe('plain');
  });

  it('connect failures: transient causes are retried, auth, a missing database and TLS are not', () => {
    const of = (fields: Record<string, unknown>) =>
      classifyConnectError(Object.assign(new Error('x'), fields));
    expect([of({ code: '28P01' }).reason, of({ code: '28P01' }).retryable]).toEqual(['auth', false]);
    expect([of({ code: '3D000' }).reason, of({ code: '3D000' }).retryable]).toEqual([
      'database-missing',
      false,
    ]);
    expect(of({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }).retryable).toBe(false);
    expect(classifyConnectError(new Error('The server does not support SSL connections')).reason).toBe('tls');
    expect([of({ code: 'ECONNREFUSED' }).reason, of({ code: 'ENOTFOUND' }).reason]).toEqual([
      'refused',
      'dns',
    ]);
    expect(of({ errors: [{ code: 'ECONNREFUSED' }] }).reason).toBe('refused');
    expect(classifyConnectError(new Error('Connection terminated due to connection timeout')).reason).toBe(
      'timeout',
    );
    const missingPassword = classifyConnectError(
      new Error('SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a non-empty string'),
    );
    expect([missingPassword.reason, missingPassword.retryable]).toEqual(['auth', false]);
    expect([of({ code: '42501' }).reason, of({ code: '42501' }).retryable]).toEqual(['auth', false]);
    for (const code of [
      'CERT_NOT_YET_VALID',
      'CERT_REVOKED',
      'UNABLE_TO_GET_ISSUER_CERT',
      'HOSTNAME_MISMATCH',
      'EPROTO',
      'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED',
      'ERR_TLS_INVALID_PROTOCOL_VERSION',
    ]) {
      expect([code, of({ code }).reason, of({ code }).retryable]).toEqual([code, 'tls', false]);
    }
    // A certificate file that is not there, and a Unix socket the server has not created yet.
    expect([
      of({ code: 'ENOENT', syscall: 'open' }).retryable,
      of({ code: 'ENOENT', syscall: 'connect' }).retryable,
      of({ code: 'ERR_SOCKET_BAD_PORT' }).retryable,
    ]).toEqual([false, true, false]);
    expect([of({ code: '57P03' }).retryable, of({ code: '53300' }).retryable, of({}).retryable]).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('connectWithDeadline: a permanent failure is one attempt; a transient one is retried while the budget allows', async () => {
    let clock = 0;
    const now = (): number => clock;
    let calls = 0;
    const auth = await connectWithDeadline(
      async () => {
        calls += 1;
        throw Object.assign(new Error('auth'), { code: '28P01' });
      },
      { deadlineMs: 60_000, now },
    );
    expect([auth.ok, auth.ok ? 0 : auth.attempts, calls]).toEqual([false, 1, 1]);
    const refused = await connectWithDeadline(
      async () => {
        clock += 100;
        throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
      },
      { deadlineMs: 700, now, minAttemptMs: 50 },
    );
    expect(refused.ok ? 0 : refused.attempts).toBeGreaterThan(1);
    const late = await connectWithDeadline(async (budget) => budget, {
      deadlineMs: 5,
      now,
      minAttemptMs: 200,
    });
    expect(late).toEqual({ ok: true, value: 200, attempts: 1 });
  });

  it('arguments: a connection string anywhere is refused unechoed; unknown options name only a plain name', () => {
    const spec = { strings: ['config'], lists: ['table'], flags: ['debug'], maxPositionals: 1 };
    const refusal = (argv: string[]): string => {
      try {
        readCliArgs(argv, spec);
      } catch (error) {
        expect(error).toBeInstanceOf(CliUsageError);
        expect((error as Error).message).not.toContain(TOKEN);
        return (error as Error).message;
      }
      throw new Error('a refusal was expected');
    };
    expect(refusal(['check', `postgres://a:${TOKEN}@h/d`])).toMatch(/connection string on the command line/);
    expect(refusal(['check', `a:${TOKEN}@h/d`])).toMatch(/connection string/);
    expect(refusal(['check', `host=h password=${TOKEN}`])).toMatch(/connection string/);
    expect(refusal(['check', `--${'y'.repeat(60)}`])).toBe('unknown option an option');
    expect(refusal(['check', 'extra'])).toBe('unexpected extra argument (not echoed)');
    expect(refusal(['check', '--config'])).toBe('--config needs a value');
    expect(refusal(['check', '--debug=yes'])).toBe('--debug takes no value');
    expect(refusal(['-c', 'x'])).toMatch(/short options/);
    expect(
      readCliArgs(['--config', 'a.json', 'check', '--table', 'a', '--table=b', '--debug'], spec),
    ).toEqual({
      strings: { config: 'a.json' },
      lists: { table: ['a', 'b'] },
      flags: new Set(['debug']),
      positionals: ['check'],
    });
    expect(looksLikeConnectionString('C:\\work\\@scope\\scope.json')).toBe(false);
    expect(looksLikeConnectionString('packages/@app/scope.json')).toBe(false);
  });

  it('milliseconds are plain digits in range; the Node gate names the version', () => {
    expect(parseMs('--t', '1500', 1, 10_000)).toBe(1500);
    for (const bad of ['5s', '1e3', '-1', '0x10', '', '0', '10001']) {
      expect(() => parseMs('--t', bad, 1, 10_000)).toThrow(CliUsageError);
    }
    expect(nodeVersionProblem('tool', '24.0.0')).toBeNull();
    expect(nodeVersionProblem('tool', '22.11.0')).toBe(
      'tool: Node.js 24 or later is required (found 22.11.0)',
    );
  });
});
