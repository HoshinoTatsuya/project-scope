import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FaultProxy } from '@hoshinotatsuya/fault-kit/tcp';
import Ajv from 'ajv';

import { EXIT_CODE } from '../cli-kit/exit-code.constant';
import { SCOPE_PROBLEM } from '../constants/scope-problem.constant';
import { scopePolicySql } from '../policy/scope-policy-sql';
import { readScopeConfig } from '../scope/read-scope-config';
import { scopeConfig } from '../scope/scope-config';
import type { CliFixture } from '../testing/cli-fixture.type';
import type { CliRun } from '../testing/cli-run.type';
import { createCliFixture } from '../testing/create-cli-fixture';
import { describeDb } from '../testing/describe-db';
import { runBuiltCli } from '../testing/run-built-cli';
import type { ProjectScope } from '../types/project-scope.type';

interface Report {
  outcome: string;
  exitCode: number;
  error: { code: string; reason: string | null; message: string; attempts: number | null } | null;
  problems: { code: string; table: string | null; detail: string }[];
  warnings: { code: string; table: string; detail: string }[];
  connection: { host: string; database: string; user: string; source: string } | null;
  checkedAs: { currentUser: string } | null;
  signal: string | null;
}

interface SarifResult {
  ruleId: string;
  ruleIndex: number;
  kind: string;
  level: string;
  locations: {
    physicalLocation?: {
      artifactLocation: { uri: string; uriBaseId?: string };
      region: { startLine: number };
    };
    logicalLocations: { fullyQualifiedName: string }[];
  }[];
  partialFingerprints: Record<string, string>;
}

interface Sarif {
  version: string;
  $schema: string;
  runs: {
    tool: { driver: { name: string; version: string; rules: { id: string }[] } };
    invocations: { executionSuccessful: boolean; exitCode: number; toolExecutionNotifications?: unknown[] }[];
    results: SarifResult[];
  }[];
}

/**
 * The BUILT bin, spawned as a child process, against real databases: the fixed schema passes with
 * exit 0, every catalog finding class of the broken schema is a finding with its stable rule id (the
 * code) and a SARIF location on the line of its table in scope.json, the connection comes from the
 * environment only and fails closed, and no run — success, finding, usage error, connect failure,
 * `--debug` — prints the password in any form (`runBuiltCli` checks every run).
 */
describeDb('the project-scope CLI, built, against PostgreSQL [PG_TEST_URL required]', () => {
  let fixture: CliFixture;
  const dirs: string[] = [];
  const seen = new Set<string>();
  const ajv = new Ajv({ allErrors: true });
  const validate = ajv.compile(
    JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'schema', 'project-scope-report.v1.schema.json'), 'utf8'),
    ),
  );

  beforeAll(async () => {
    fixture = await createCliFixture();
  }, 60_000);
  afterAll(async () => {
    await fixture?.drop();
    for (const dir of dirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const workDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'project-scope-cli-'));
    dirs.push(dir);
    return dir;
  };
  const configFile = (dir: string, scope: ProjectScope): string => {
    writeFileSync(join(dir, 'scope.json'), `${JSON.stringify(scopeConfig(scope), null, 2)}\n`);
    return 'scope.json';
  };
  const cli = (
    args: readonly string[],
    env: Record<string, string>,
    cwd: string = workDir(),
    onStderr?: (text: string, kill: (signal: NodeJS.Signals) => void) => void,
  ): Promise<CliRun> =>
    runBuiltCli(args, {
      env,
      cwd,
      secrets: [fixture.token, fixture.secret],
      ...(onStderr ? { onStderr } : {}),
    });
  const report = (text: string): Report => {
    const document = JSON.parse(text) as Report;
    if (!validate(document)) {
      throw new Error(`the report does not match the schema: ${ajv.errorsText(validate.errors)}`);
    }
    for (const problem of document.problems) {
      seen.add(problem.code);
    }
    return document;
  };
  const sarifOf = (text: string): Sarif => {
    const document = JSON.parse(text) as Sarif;
    const run = document.runs[0];
    expect(document.version).toBe('2.1.0');
    expect(document.$schema).toBe('https://json.schemastore.org/sarif-2.1.0.json');
    expect(run?.tool.driver.name).toBe('project-scope');
    expect(run?.tool.driver.rules.map((rule) => rule.id)).toEqual([
      ...Object.values(SCOPE_PROBLEM),
      'session-owns-table',
    ]);
    for (const result of run?.results ?? []) {
      expect(run?.tool.driver.rules[result.ruleIndex]?.id).toBe(result.ruleId);
      // kind other than fail would require level none, which reads as clean: every result fails; a warning
      // (session-owns-table) has level warning.
      expect([result.kind, result.level]).toEqual([
        'fail',
        result.ruleId === 'session-owns-table' ? 'warning' : 'error',
      ]);
      expect(result.locations[0]?.logicalLocations[0]?.fullyQualifiedName).toMatch(/\S/);
      expect(Object.values(result.partialFingerprints)[0]).toMatch(/^[0-9a-f]{64}$/);
      const physical = result.locations[0]?.physicalLocation;
      if (physical !== undefined) {
        expect(physical.artifactLocation.uri).not.toMatch(/\\|^\//);
        expect(physical.region.startLine).toBeGreaterThanOrEqual(1);
      }
    }
    return document;
  };
  const env = (role: string, database: string): Record<string, string> => ({
    DATABASE_URL: fixture.url(role, database),
  });

  it('the fixed schema: exit 0, ready, no problems; the JSON on stdout equals --json-file; SARIF lists every rule and no result', async () => {
    const dir = workDir();
    const config = configFile(dir, fixture.scopes.fixed);
    const run = await cli(
      [
        'check',
        '--config',
        config,
        '--format',
        'json',
        '--json-file',
        'report.json',
        '--sarif-file',
        'report.sarif',
      ],
      env(fixture.roles.fixedApp, fixture.databases.fixed),
      dir,
    );
    expect(run.code).toBe(EXIT_CODE.ok);
    const document = report(run.stdout);
    expect([document.outcome, document.exitCode, document.problems, document.warnings]).toEqual([
      'ready',
      0,
      [],
      [],
    ]);
    expect(document.connection).toEqual({
      host: fixture.host,
      port: fixture.port,
      database: fixture.databases.fixed,
      user: fixture.roles.fixedApp,
      source: 'DATABASE_URL',
    });
    expect(document.checkedAs?.currentUser).toBe(fixture.roles.fixedApp);
    expect(run.files['report.json']).toBe(run.stdout);
    const sarif = sarifOf(run.files['report.sarif'] as string);
    expect(sarif.runs[0]?.results).toEqual([]);
    expect(sarif.runs[0]?.invocations[0]).toEqual({ executionSuccessful: true, exitCode: 0 });
    expect(run.stderr).toContain(
      `connecting to ${fixture.host}:${fixture.port}/${fixture.databases.fixed} as ${fixture.roles.fixedApp}`,
    );
  });

  it('the broken schema: every catalog finding class for the application role, each a SARIF result on the line of its declaration', async () => {
    const dir = workDir();
    const config = configFile(dir, fixture.scopes.broken);
    const run = await cli(
      ['check', '--config', config, '--format', 'sarif', '--json-file', 'report.json'],
      env(fixture.roles.brokenApp, fixture.databases.broken),
      dir,
    );
    expect(run.code).toBe(EXIT_CODE.findings);
    const document = report(run.files['report.json'] as string);
    expect(document.outcome).toBe('not-ready');
    const codes = [...new Set(document.problems.map((problem) => problem.code))].sort();
    const expected = Object.values(SCOPE_PROBLEM)
      .filter(
        (code) =>
          !(
            [
              SCOPE_PROBLEM.superuser,
              SCOPE_PROBLEM.bypassRls,
              SCOPE_PROBLEM.maintenanceRole,
              SCOPE_PROBLEM.undetermined,
            ] as string[]
          ).includes(code),
      )
      .sort();
    expect(codes).toEqual(expected);
    const sarif = sarifOf(run.stdout);
    const all = sarif.runs[0]?.results ?? [];
    // The findings, then the warnings: the application role owns own_not_forced (it set its policy itself).
    expect(all.map((result) => result.ruleId)).toEqual([
      ...document.problems.map((problem) => problem.code),
      'session-owns-table',
    ]);
    expect(document.warnings.map((warning) => [warning.code, warning.table])).toEqual([
      ['session-owns-table', 'own_not_forced'],
    ]);
    const results = all.filter((result) => result.level === 'error');
    expect(sarif.runs[0]?.invocations[0]).toEqual({ executionSuccessful: true, exitCode: 10 });
    const lines = readFileSync(join(dir, config), 'utf8').split('\n');
    const listed = fixture.scopes.broken.tables;
    results.forEach((result, index) => {
      const problem = document.problems[index];
      const physical = result.locations[0]?.physicalLocation;
      expect(physical?.artifactLocation).toEqual({ uri: 'scope.json', uriBaseId: 'SRCROOT' });
      const line = lines[(physical?.region.startLine ?? 0) - 1] ?? '';
      const table = problem?.table?.split('/')[0]?.replace(/^public\./, '') ?? null;
      if (problem?.code === 'maintenance-role' || problem?.code === 'member-of-maintenance-role') {
        expect(line).toContain('"maintenanceRole"');
      } else if (table === null) {
        expect(line).toContain('"setting"');
      } else if (problem?.code !== 'unlisted-table' && listed.includes(table)) {
        expect(line.trim()).toMatch(new RegExp(`^"${table}",?$`));
      } else {
        expect(line).toContain('"tables"');
      }
    });
    // A listed table with a finding points at its own line, not at the "tables" key.
    const forcedLine = results.find((result) => result.ruleId === 'rls-not-forced')?.locations[0]
      ?.physicalLocation;
    expect(lines[(forcedLine?.region.startLine ?? 0) - 1]?.trim()).toBe('"not_forced",');
  });

  it('a superuser, a BYPASSRLS role and the maintenance role on the fixed schema: superuser, bypass-rls, maintenance-role', async () => {
    // A superuser also holds TRUNCATE on every table: the role finding comes with those.
    for (const [role, code, alone] of [
      [fixture.roles.superuser, SCOPE_PROBLEM.superuser, false],
      [fixture.roles.bypass, SCOPE_PROBLEM.bypassRls, true],
      [fixture.roles.fixedMaintenance, SCOPE_PROBLEM.maintenanceRole, true],
    ] as const) {
      const dir = workDir();
      const run = await cli(
        ['check', '--config', configFile(dir, fixture.scopes.fixed), '--json'],
        env(role, fixture.databases.fixed),
        dir,
      );
      const codes = report(run.stdout).problems.map((problem) => problem.code);
      expect([run.code, alone ? codes : codes.filter((found) => found === code)]).toEqual([
        EXIT_CODE.findings,
        [code],
      ]);
    }
  }, 30_000);

  it('could not determine is exit 11, not 0: no TEMP privilege for the reference; a ceiling of 1 ms', async () => {
    await fixture.admin(
      fixture.databases.fixed,
      `REVOKE TEMP ON DATABASE ${fixture.databases.fixed} FROM PUBLIC`,
    );
    try {
      const dir = workDir();
      const run = await cli(
        [
          'check',
          '--config',
          configFile(dir, fixture.scopes.fixed),
          '--format',
          'sarif',
          '--json-file',
          'r.json',
        ],
        env(fixture.roles.fixedApp, fixture.databases.fixed),
        dir,
      );
      expect(run.code).toBe(EXIT_CODE.undetermined);
      const document = report(run.files['r.json'] as string);
      expect([document.outcome, [...new Set(document.problems.map((problem) => problem.code))]]).toEqual([
        'undetermined',
        [SCOPE_PROBLEM.undetermined],
      ]);
      const sarif = sarifOf(run.stdout);
      expect(sarif.runs[0]?.invocations[0]?.executionSuccessful).toBe(false);
      expect(sarif.runs[0]?.results.map((result) => [result.ruleId, result.level])).toEqual([
        ['undetermined', 'error'],
      ]);
    } finally {
      await fixture.admin(
        fixture.databases.fixed,
        `GRANT TEMP ON DATABASE ${fixture.databases.fixed} TO PUBLIC`,
      );
    }
    const dir = workDir();
    const run = await cli(
      ['check', '--config', configFile(dir, fixture.scopes.fixed), '--json', '--timeout-ms', '1'],
      env(fixture.roles.fixedApp, fixture.databases.fixed),
      dir,
    );
    expect(run.code).toBe(EXIT_CODE.undetermined);
    expect(report(run.stdout).problems).toEqual([
      { code: SCOPE_PROBLEM.undetermined, table: null, detail: 'check: did not fit into 1 ms' },
    ]);
  }, 30_000);

  it('the runs above cover every finding code of SCOPE_PROBLEM', () => {
    expect([...seen].sort()).toEqual(Object.values(SCOPE_PROBLEM).sort());
  });

  it('text output: the verdict on stdout, diagnostics on stderr; flags instead of a file; a URL without password plus PGPASSWORD', async () => {
    const url = new URL(fixture.url(fixture.roles.fixedApp, fixture.databases.fixed));
    url.password = '';
    const run = await cli(
      [
        'check',
        '--setting',
        'app.tenant_id',
        '--column',
        'tenant_id',
        '--column-type',
        'uuid',
        '--table',
        'invoices',
        '--table',
        'payments',
        '--maintenance-role',
        fixture.roles.fixedMaintenance,
      ],
      { DATABASE_URL: url.toString(), PGPASSWORD: fixture.secret },
    );
    expect(run.code).toBe(EXIT_CODE.ok);
    expect(run.stdout).toMatch(/^project-scope check: ready, 0 problems \(checked as ps_cli_app_f_/);
    expect(run.stderr).toContain('connected (checked role, attempt 1)');
  });

  it('flags instead of a file: SARIF results carry only the logical location', async () => {
    const run = await cli(
      [
        'check',
        '--setting',
        'app.tenant_id',
        '--column',
        'tenant_id',
        '--column-type',
        'uuid',
        '--table',
        'invoices',
        '--format',
        'sarif',
      ],
      env(fixture.roles.fixedApp, fixture.databases.fixed),
    );
    // payments has the scope column and is not listed here: unlisted-table.
    expect(run.code).toBe(EXIT_CODE.findings);
    const results = sarifOf(run.stdout).runs[0]?.results ?? [];
    expect(results.map((result) => [result.ruleId, result.locations[0]?.physicalLocation])).toEqual([
      ['unlisted-table', undefined],
    ]);
    expect(results[0]?.locations[0]?.logicalLocations[0]?.fullyQualifiedName).toBe('public.payments');
  });

  it.each([
    ['no scope at all', ['check'], /the scope is required/],
    [
      'a config file and flags',
      ['check', '--config', 'scope.json', '--table', 'x'],
      /either with --config or with flags/,
    ],
    [
      'a partial flag set',
      ['check', '--setting', 'app.x', '--table', 'x'],
      /missing --column, --column-type/,
    ],
    ['an unknown option', ['check', '--config', 'scope.json', '--colour'], /unknown option --colour/],
    ['an unknown command', ['inspect'], /the command must be check or policies/],
    ['an extra argument', ['check', 'more', '--config', 'scope.json'], /unexpected extra argument/],
    [
      'a bad number',
      ['check', '--config', 'scope.json', '--timeout-ms', '5s'],
      /--timeout-ms takes milliseconds/,
    ],
    [
      'a bad format',
      ['check', '--config', 'scope.json', '--format', 'xml'],
      /--format takes text, json, sarif/,
    ],
  ])('usage: %s — exit 2 before connecting', async (_label, args, message) => {
    const dir = workDir();
    configFile(dir, fixture.scopes.fixed);
    const run = await cli([...args, '--json'], env(fixture.roles.fixedApp, fixture.databases.fixed), dir);
    expect(run.code).toBe(EXIT_CODE.usage);
    const document = report(run.stdout);
    expect([document.outcome, document.error?.code, document.connection]).toEqual([
      'usage-error',
      'usage',
      null,
    ]);
    expect(document.error?.message).toMatch(message);
  });

  it.each([
    ['version 2', { version: 2 }, /version must be 1/],
    ['an unknown key (a typo of maintenanceRole)', { maintenaceRole: 'x' }, /unknown key "maintenaceRole"/],
    ['an empty table list', { tables: [] }, /a scope without tables protects nothing/],
    ['a missing key', { column: undefined }, /missing key column/],
    ['a key twice (JSON keeps the last silently)', 'duplicate', /the key "tables" appears twice/],
  ])('scope.json fails closed: %s — exit 2', async (_label, change, message) => {
    const dir = workDir();
    const config = JSON.stringify(scopeConfig(fixture.scopes.fixed));
    writeFileSync(
      join(dir, 'scope.json'),
      change === 'duplicate'
        ? config.replace(/}$/, ',"tables":["invoices"]}')
        : JSON.stringify({ ...scopeConfig(fixture.scopes.fixed), ...(change as Record<string, unknown>) }),
    );
    const run = await cli(
      ['check', '--config', 'scope.json', '--json'],
      env(fixture.roles.fixedApp, fixture.databases.fixed),
      dir,
    );
    expect([run.code, report(run.stdout).error?.message]).toEqual([
      EXIT_CODE.usage,
      expect.stringMatching(message),
    ]);
  });

  it('scope.json in UTF-16 is refused with the fix named; with a UTF-8 byte order mark it is read', async () => {
    const text = JSON.stringify(scopeConfig(fixture.scopes.fixed));
    const dir = workDir();
    writeFileSync(
      join(dir, 'scope.json'),
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]),
    );
    const utf16 = await cli(
      ['check', '--config', 'scope.json'],
      env(fixture.roles.fixedApp, fixture.databases.fixed),
      dir,
    );
    expect([utf16.code, utf16.stderr]).toEqual([
      EXIT_CODE.usage,
      expect.stringContaining('save it as UTF-8'),
    ]);
    const bom = workDir();
    writeFileSync(join(bom, 'scope.json'), `﻿${text}`);
    const read = await cli(
      ['check', '--config', 'scope.json'],
      env(fixture.roles.fixedApp, fixture.databases.fixed),
      bom,
    );
    expect(read.code).toBe(EXIT_CODE.ok);
  });

  it('the connection fails closed and is never echoed: unset, empty, another scheme, no scheme, an unparsable URL, a URL as an argument', async () => {
    const dir = workDir();
    const config = configFile(dir, fixture.scopes.fixed);
    const good = fixture.url(fixture.roles.fixedApp, fixture.databases.fixed);
    const bare = good.replace(/^postgres:\/\//, '');
    const cases: [string[], Record<string, string>, RegExp][] = [
      [[], {}, /DATABASE_URL is not set/],
      [[], { DATABASE_URL: '' }, /DATABASE_URL is empty/],
      [[], { DATABASE_URL: good.replace('postgres:', 'mysql:') }, /must start with postgres:\/\//],
      [[], { DATABASE_URL: bare }, /must start with postgres:\/\//],
      [[], { DATABASE_URL: good.replace(/:\d+\//, ':badport/') }, /not a valid URL; percent-encode/],
      [[good], { DATABASE_URL: good }, /a connection string on the command line/],
      [['--url-env', good], {}, /a connection string on the command line/],
      [[`--url-env=${bare}`], {}, /a connection string on the command line/],
      [['--url-env', 'NOT-A-NAME'], {}, /takes the NAME of an environment variable/],
      [['--pg-env'], { PGDATABASE: 'x' }, /--pg-env needs PGHOST/],
      [['--pg-env', '--url-env', 'OTHER'], { PGHOST: 'h', PGDATABASE: 'x' }, /exclude each other/],
    ];
    for (const [extra, variables, message] of cases) {
      const run = await cli(['check', '--config', config, '--json', ...extra], variables, dir);
      expect([run.code, report(run.stdout).error?.message]).toEqual([
        EXIT_CODE.usage,
        expect.stringMatching(message),
      ]);
    }
  }, 30_000);

  it('an unwritable report path is exit 2 before connecting', async () => {
    const dir = workDir();
    const run = await cli(
      ['check', '--config', configFile(dir, fixture.scopes.fixed), '--json-file', 'missing/dir/report.json'],
      env(fixture.roles.fixedApp, fixture.databases.fixed),
      dir,
    );
    expect([run.code, run.stderr]).toEqual([
      EXIT_CODE.usage,
      expect.stringMatching(/--json-file \S+: cannot write there \(ENOENT\)/),
    ]);
    expect(run.stderr).not.toContain('connecting');
  });

  it('--json-file naming a directory, or the same file as --sarif-file: exit 2 before connecting, ONE document', async () => {
    const dir = workDir();
    const config = configFile(dir, fixture.scopes.fixed);
    mkdirSync(join(dir, 'adir'));
    for (const [extra, message] of [
      [['--json-file', 'adir'], /--json-file \S+adir: is a directory/],
      [
        ['--json-file', 'r.json', '--sarif-file', './r.json'],
        /--json-file and --sarif-file name the same file/,
      ],
    ] as const) {
      const run = await cli(
        ['check', '--config', config, '--json', ...extra],
        env(fixture.roles.fixedApp, fixture.databases.fixed),
        dir,
      );
      const document = report(run.stdout);
      expect([run.code, document.outcome, document.connection]).toEqual([
        EXIT_CODE.usage,
        'usage-error',
        null,
      ]);
      expect(document.error?.message).toMatch(message);
      expect(run.stderr).not.toContain('connecting');
    }
  });

  it('a report file that cannot be renamed at the end: the verdict and its exit code stand, ONE document, stderr says so', async () => {
    const dir = workDir();
    let made = false;
    const run = await cli(
      ['check', '--config', configFile(dir, fixture.scopes.fixed), '--json', '--json-file', 'late.json'],
      env(fixture.roles.fixedApp, fixture.databases.fixed),
      dir,
      (text) => {
        // The path was writable at the start; it becomes a non-empty directory while the check runs.
        if (!made && text.includes('connecting to')) {
          made = true;
          mkdirSync(join(dir, 'late.json', 'inside'), { recursive: true });
        }
      },
    );
    expect(made).toBe(true);
    const document = report(run.stdout);
    expect([run.code, document.outcome]).toEqual([EXIT_CODE.ok, 'ready']);
    expect(run.stderr).toContain('the report was not written');
    expect(readdirSync(dir).sort()).toEqual(['late.json', 'scope.json']);
  });

  it('a password with an unencoded "/" that makes the rest look like a port: exit 2, never read as host and port', async () => {
    const dir = workDir();
    const config = configFile(dir, fixture.scopes.fixed);
    // A short connect ceiling: without the refusal the run would try host "app", port 5544 and end with exit 3.
    const run = await cli(
      ['check', '--config', config, '--json', '--connect-timeout-ms', '2000'],
      {
        DATABASE_URL: `postgres://${fixture.roles.fixedApp}:5544/${fixture.token}@${fixture.host}:${fixture.port}/${fixture.databases.fixed}`,
      },
      dir,
    );
    const document = report(run.stdout);
    expect([run.code, document.outcome, document.connection]).toEqual([EXIT_CODE.usage, 'usage-error', null]);
    expect(document.error?.message).toContain('"@" after the host part');
  });

  it('a user:password@host argument with "/" or "\\" in the password is refused unechoed', async () => {
    const dir = workDir();
    const config = configFile(dir, fixture.scopes.fixed);
    for (const argument of [`app:pa/ss${fixture.token}@db/app`, `app:pa\\ss${fixture.token}@db/app`]) {
      const run = await cli(
        ['check', '--config', config, '--json', '--source-root', argument],
        env(fixture.roles.fixedApp, fixture.databases.fixed),
        dir,
      );
      expect([run.code, report(run.stdout).error?.message]).toEqual([
        EXIT_CODE.usage,
        expect.stringMatching(/connection string on the command line/),
      ]);
    }
  });

  it('the checked role owns a scope table (FORCE on): ready with a warning; --fail-on-warnings: exit 10', async () => {
    await fixture.admin(fixture.databases.fixed, `ALTER TABLE payments OWNER TO ${fixture.roles.fixedApp}`);
    try {
      const dir = workDir();
      const config = configFile(dir, fixture.scopes.fixed);
      const run = await cli(
        ['check', '--config', config, '--json', '--sarif-file', 'r.sarif'],
        env(fixture.roles.fixedApp, fixture.databases.fixed),
        dir,
      );
      const document = report(run.stdout);
      expect([run.code, document.outcome, document.problems]).toEqual([EXIT_CODE.ok, 'ready', []]);
      expect(document.warnings).toEqual([
        { code: 'session-owns-table', table: 'payments', detail: expect.stringContaining('NO FORCE') },
      ]);
      const results = sarifOf(run.files['r.sarif'] as string).runs[0]?.results ?? [];
      expect(results.map((result) => [result.ruleId, result.level])).toEqual([
        ['session-owns-table', 'warning'],
      ]);
      const text = await cli(
        ['check', '--config', config],
        env(fixture.roles.fixedApp, fixture.databases.fixed),
        dir,
      );
      expect([text.code, text.stdout]).toEqual([
        EXIT_CODE.ok,
        expect.stringContaining('warning [session-owns-table] payments:'),
      ]);
      const strict = await cli(
        ['check', '--config', config, '--json', '--fail-on-warnings'],
        env(fixture.roles.fixedApp, fixture.databases.fixed),
        dir,
      );
      expect([strict.code, report(strict.stdout).outcome]).toEqual([EXIT_CODE.findings, 'not-ready']);
    } finally {
      await fixture.admin(fixture.databases.fixed, `ALTER TABLE payments OWNER TO ${fixture.roles.owner}`);
    }
    // The owner role again: no warning.
    const cleanDir = workDir();
    const clean = await cli(
      ['check', '--config', configFile(cleanDir, fixture.scopes.fixed), '--json', '--fail-on-warnings'],
      env(fixture.roles.fixedApp, fixture.databases.fixed),
      cleanDir,
    );
    expect([clean.code, report(clean.stdout).warnings]).toEqual([EXIT_CODE.ok, []]);
  });

  it('without the pg package: check is exit 2 with the fix named (not a stack), policies still runs', async () => {
    const bare = workDir();
    const ROOT = join(__dirname, '..', '..');
    cpSync(join(ROOT, 'dist'), join(bare, 'pkg', 'dist'), { recursive: true });
    cpSync(join(ROOT, 'package.json'), join(bare, 'pkg', 'package.json'));
    const dir = workDir();
    const config = configFile(dir, fixture.scopes.fixed);
    const bin = join(bare, 'pkg', 'dist', 'cli', 'project-scope.js');
    const run = (args: string[]) =>
      spawnSync(process.execPath, [bin, ...args], {
        cwd: dir,
        env: {
          PATH: process.env.PATH ?? '',
          DATABASE_URL: fixture.url(fixture.roles.fixedApp, fixture.databases.fixed),
        },
        encoding: 'utf8',
      });
    const check = run(['check', '--config', config, '--json']);
    expect([check.status, report(check.stdout).error?.message]).toEqual([
      EXIT_CODE.usage,
      expect.stringContaining('the pg package (node-postgres) is not installed'),
    ]);
    expect(check.stdout + check.stderr).not.toContain(fixture.token);
    expect(check.stderr).not.toMatch(/\n\s+at /);
    const policies = run(['policies', '--config', config]);
    expect([policies.status, policies.stdout]).toEqual([EXIT_CODE.ok, scopePolicySql(fixture.scopes.fixed)]);
  });

  it('connect failures are exit 3 with the cause: a wrong password and a missing database stop at once; a closed port is retried', async () => {
    const dir = workDir();
    const config = configFile(dir, fixture.scopes.fixed);
    // The deadline leaves room for a second attempt of at least the minimum attempt budget (1 s).
    const cases: [string, string, number | 'many', string][] = [
      [
        fixture.url(fixture.roles.fixedApp, fixture.databases.fixed, `${fixture.secret}-wrong`),
        'auth',
        1,
        '1500',
      ],
      [
        fixture.url(fixture.roles.fixedApp, `${fixture.databases.fixed}_missing`),
        'database-missing',
        1,
        '1500',
      ],
      [
        fixture.url(fixture.roles.fixedApp, fixture.databases.fixed).replace(/:\d+\//, ':1/'),
        'refused',
        'many',
        '1500',
      ],
      [
        fixture
          .url(fixture.roles.fixedApp, fixture.databases.fixed)
          .replace(fixture.host, 'project-scope.invalid'),
        'dns',
        'many',
        '4000',
      ],
    ];
    for (const [url, reason, attempts, deadline] of cases) {
      const run = await cli(
        ['check', '--config', config, '--json', '--connect-timeout-ms', deadline],
        { DATABASE_URL: url },
        dir,
      );
      const document = report(run.stdout);
      expect([run.code, document.outcome, document.error?.reason]).toEqual([
        EXIT_CODE.connect,
        'connect-failed',
        reason,
      ]);
      if (attempts === 'many') {
        expect(document.error?.attempts).toBeGreaterThan(1);
      } else {
        expect(document.error?.attempts).toBe(attempts);
      }
    }
  }, 30_000);

  it('a server that accepts and never answers: exit 3, timeout; sslmode=require on a server without TLS: tls, the driver warning on one line', async () => {
    const proxy = await FaultProxy.start({ host: fixture.host, port: fixture.port });
    try {
      proxy.blackholeNew();
      const url = new URL(fixture.url(fixture.roles.fixedApp, fixture.databases.fixed));
      url.hostname = proxy.host;
      url.port = String(proxy.port);
      const dir = workDir();
      const run = await cli(
        [
          'check',
          '--config',
          configFile(dir, fixture.scopes.fixed),
          '--json',
          '--connect-timeout-ms',
          '1000',
        ],
        { DATABASE_URL: url.toString() },
        dir,
      );
      expect([run.code, report(run.stdout).error?.reason]).toEqual([EXIT_CODE.connect, 'timeout']);
    } finally {
      await proxy.close();
    }
    const dir = workDir();
    const run = await cli(
      ['check', '--config', configFile(dir, fixture.scopes.fixed), '--json', '--connect-timeout-ms', '1000'],
      { DATABASE_URL: `${fixture.url(fixture.roles.fixedApp, fixture.databases.fixed)}?sslmode=require` },
      dir,
    );
    expect([run.code, report(run.stdout).error?.reason]).toEqual([EXIT_CODE.connect, 'tls']);
    const warnings = run.stderr.split('\n').filter((line) => line.includes('warning: '));
    expect(warnings.length).toBeLessThanOrEqual(1);
  }, 30_000);

  it('the scrubber is the choke point: a field printed on purpose (the database name) that equals PGPASSWORD comes out as ***', async () => {
    const value = `Ch"o\\ke-${fixture.token}`;
    const url = new URL(fixture.url(fixture.roles.fixedApp, fixture.databases.fixed));
    url.password = '';
    url.pathname = `/${value}`;
    const dir = workDir();
    const run = await runBuiltCli(
      ['check', '--config', configFile(dir, fixture.scopes.fixed), '--json', '--json-file', 'report.json'],
      { env: { DATABASE_URL: url.toString(), PGPASSWORD: value }, cwd: dir, secrets: [value, fixture.token] },
    );
    const document = report(run.stdout);
    expect([run.code, document.error?.reason, document.connection?.database]).toEqual([
      EXIT_CODE.connect,
      'auth',
      '***',
    ]);
    expect(run.stderr).toContain(`:${fixture.port}/*** as ${fixture.roles.fixedApp}`);
    expect(run.files['report.json']).toBe(run.stdout);
    // The same with JSON log lines: every message is scrubbed before it is serialised (JSON escapes `"` and `\`).
    const logged = await runBuiltCli(
      ['check', '--config', configFile(dir, fixture.scopes.fixed), '--json', '--log-format', 'json'],
      { env: { DATABASE_URL: url.toString(), PGPASSWORD: value }, cwd: dir, secrets: [value, fixture.token] },
    );
    const lines = logged.stderr
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { msg: string });
    expect(lines.some((line) => line.msg.includes(`/*** as ${fixture.roles.fixedApp}`))).toBe(true);
  });

  it('--debug adds the stack of a failure, still without the password', async () => {
    const dir = workDir();
    const run = await cli(
      ['check', '--config', configFile(dir, fixture.scopes.fixed), '--debug'],
      {
        DATABASE_URL: fixture.url(fixture.roles.fixedApp, fixture.databases.fixed, `${fixture.secret}-wrong`),
      },
      dir,
    );
    expect(run.code).toBe(EXIT_CODE.connect);
    expect(run.stderr).toMatch(/\n\s+at /);
    expect(run.stderr).toContain('password authentication failed');
  });

  it('SIGTERM while connecting and SIGTERM in the middle of the check: exit 8, interrupted, the signal named', async () => {
    const dir = workDir();
    const config = configFile(dir, fixture.scopes.fixed);
    let sent = false;
    const connecting = await cli(
      ['check', '--config', config, '--json', '--connect-timeout-ms', '20000'],
      { DATABASE_URL: fixture.url(fixture.roles.fixedApp, fixture.databases.fixed).replace(/:\d+\//, ':1/') },
      dir,
      (text, kill) => {
        if (!sent && text.includes('connect attempt 1 failed')) {
          sent = true;
          kill('SIGTERM');
        }
      },
    );
    const interrupted = report(connecting.stdout);
    expect([connecting.code, interrupted.outcome, interrupted.signal]).toEqual([
      EXIT_CODE.interrupted,
      'interrupted',
      'SIGTERM',
    ]);
    const proxy = await FaultProxy.start({ host: fixture.host, port: fixture.port });
    try {
      // Every packet waits 150 ms each way: the check takes seconds, the signal comes right after connecting.
      proxy.latency(150);
      const url = new URL(fixture.url(fixture.roles.fixedApp, fixture.databases.fixed));
      url.hostname = proxy.host;
      url.port = String(proxy.port);
      let signalled = false;
      const run = await cli(
        ['check', '--config', config, '--json'],
        { DATABASE_URL: url.toString() },
        dir,
        (text, kill) => {
          if (!signalled && text.includes('connected (checked role')) {
            signalled = true;
            kill('SIGTERM');
          }
        },
      );
      const document = report(run.stdout);
      expect([
        run.code,
        document.outcome,
        document.signal,
        document.problems.map((problem) => problem.code),
      ]).toEqual([EXIT_CODE.interrupted, 'interrupted', 'SIGTERM', [SCOPE_PROBLEM.undetermined]]);
    } finally {
      await proxy.close();
    }
  }, 45_000);

  it('SIGTERM while the server accepts and never answers: exit 8 at once, not after the attempt times out', async () => {
    const proxy = await FaultProxy.start({ host: fixture.host, port: fixture.port });
    try {
      proxy.blackholeNew();
      const url = new URL(fixture.url(fixture.roles.fixedApp, fixture.databases.fixed));
      url.hostname = proxy.host;
      url.port = String(proxy.port);
      const dir = workDir();
      let sent = false;
      const run = await cli(
        ['check', '--config', configFile(dir, fixture.scopes.fixed), '--json'],
        { DATABASE_URL: url.toString() },
        dir,
        (text, kill) => {
          if (!sent && text.includes('connecting to')) {
            // The socket is open by then, and the attempt has 10 s.
            sent = true;
            setTimeout(() => kill('SIGTERM'), 300);
          }
        },
      );
      const document = report(run.stdout);
      expect([run.code, document.signal]).toEqual([EXIT_CODE.interrupted, 'SIGTERM']);
      // The attempt ended by the signal: one that ran out of time says "timeout".
      expect(document.error?.message).toMatch(/interrupted/);
      expect(document.error?.message).not.toMatch(/timeout/);
    } finally {
      await proxy.close();
    }
  }, 30_000);

  it('the reported connection is the one the driver opens: the query of the URL and the PG* variables count', async () => {
    const dir = workDir();
    const config = configFile(dir, fixture.scopes.fixed);
    const url = new URL(fixture.url(fixture.roles.fixedApp, fixture.databases.fixed));
    const opened = { host: fixture.host, port: fixture.port, database: fixture.databases.fixed };
    // The host and the port of the authority part are closed: only the query leads to the server.
    const query = new URL(url);
    query.port = '1';
    query.searchParams.set('host', fixture.host);
    query.searchParams.set('port', String(fixture.port));
    const noPort = new URL(url);
    noPort.port = '';
    for (const env of [
      { DATABASE_URL: query.toString() },
      { DATABASE_URL: noPort.toString(), PGPORT: String(fixture.port) },
    ]) {
      const run = await cli(['check', '--config', config, '--json'], env, dir);
      expect([run.code, report(run.stdout).connection]).toEqual([
        EXIT_CODE.ok,
        { ...opened, user: fixture.roles.fixedApp, source: 'DATABASE_URL' },
      ]);
    }
  }, 30_000);

  it('a reader that closed the pipe does not change the exit code', async () => {
    const dir = workDir();
    const bin = join(__dirname, '..', '..', 'dist', 'cli', 'project-scope.js');
    const closed = (args: string, env: Record<string, string>) =>
      spawnSync('/bin/bash', ['-c', `"$NODE" "$BIN" ${args} | true; echo "code \${PIPESTATUS[0]}"`], {
        cwd: dir,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', NODE: process.execPath, BIN: bin, ...env },
      });
    configFile(dir, fixture.scopes.fixed);
    const refused = closed('check --config scope.json --json', {});
    expect(refused.stdout).toContain(`code ${EXIT_CODE.usage}\n`);
    expect(refused.stderr).not.toContain('EPIPE');
    expect(closed('policies --config scope.json', {}).stdout).toContain(`code ${EXIT_CODE.ok}\n`);
  }, 30_000);

  it('a hot standby check takes the policy reference from --reference-url-env (here the same primary): ready', async () => {
    const dir = workDir();
    const run = await cli(
      ['check', '--config', configFile(dir, fixture.scopes.fixed), '--reference-url-env', 'PRIMARY_URL'],
      {
        DATABASE_URL: fixture.url(fixture.roles.fixedApp, fixture.databases.fixed),
        PRIMARY_URL: fixture.url(fixture.roles.fixedApp, fixture.databases.fixed),
      },
      dir,
    );
    expect([run.code, run.stderr]).toEqual([
      EXIT_CODE.ok,
      expect.stringContaining('policy reference, PRIMARY_URL'),
    ]);
  });

  it('policies prints the SQL of scopePolicySql without any database; --only-table narrows it', async () => {
    const dir = workDir();
    const config = configFile(dir, fixture.scopes.fixed);
    const all = await cli(['policies', '--config', config], {}, dir);
    expect([all.code, all.stdout]).toEqual([
      EXIT_CODE.ok,
      scopePolicySql(readScopeConfig(readFileSync(join(dir, config), 'utf8'))),
    ]);
    const one = await cli(['policies', '--config', config, '--only-table', 'payments'], {}, dir);
    expect(one.stdout).toBe(scopePolicySql(fixture.scopes.fixed, { tables: ['payments'] }));
    const refused = await cli(['policies', '--config', config, '--format', 'json'], {}, dir);
    expect(refused.code).toBe(EXIT_CODE.usage);
  });

  it('help and version: exit 0 on stdout; no arguments: the help on stderr, exit 2', async () => {
    const help = await cli(['check', '--help'], {});
    expect([help.code, help.stdout]).toEqual([
      EXIT_CODE.ok,
      expect.stringContaining('Usage: project-scope check'),
    ]);
    const version = await cli(['--version'], {});
    const manifest = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as {
      version: string;
    };
    expect(version.stdout).toBe(`project-scope ${manifest.version}\n`);
    const none = await cli([], {});
    expect([none.code, none.stdout, none.stderr]).toEqual([
      EXIT_CODE.usage,
      '',
      expect.stringContaining('Usage:'),
    ]);
  });

  it('the report schema is not vacuous: a document without outcome or with an unknown exit code fails', () => {
    const base = {
      schemaVersion: 1,
      tool: 'project-scope',
      toolVersion: '1',
      command: 'check',
      outcome: 'ready',
      exitCode: 0,
      startedAt: '2026-12-08T00:00:00.000Z',
      durationMs: 1,
      connection: null,
      error: null,
      signal: null,
      scope: null,
      config: null,
      checkedAs: null,
      serverVersionNum: null,
      problems: [],
      warnings: [],
      summary: { total: 0, warnings: 0, undetermined: 0, byCode: {} },
    };
    expect(validate(base)).toBe(true);
    const { outcome: _outcome, ...withoutOutcome } = base;
    expect(validate(withoutOutcome)).toBe(false);
    expect(validate({ ...base, exitCode: 4 })).toBe(false);
  });
});
