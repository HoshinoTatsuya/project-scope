# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses
[Semantic Versioning](https://semver.org/) (before 1.0 a breaking change bumps the minor version).

## 0.6.2 — 2026-12-22

### Changed

- Peer `@hoshinotatsuya/pg-runtime` also accepts ^0.14.1 (tested on 0.14.1, now the devDependency). 0.14.0 is not in the range:
  with it a refused nested `withScope` rolled back the outer one too.
- With pg-runtime 0.14.1 nested `withScope` calls started together (`Promise.all`) run one after another, and the rollback of one
  no longer erases what its neighbour wrote and reported as done. With earlier versions it still does; the README says so.

### Tests

- PgBouncer 1.26.2 (ten security fixes) replaces 1.26.1 in the pooler suite and in `repro/`. If you run 1.26.1 or older, upgrade it.
- The consumer matrix covers pg-runtime 0.14.1, 0.13.2, 0.11.0, 0.10.0 and 0.9.1.

### Documentation

- README: pgrls (run over the databases of `repro/`) and rlsgrid (from its README) in the comparison table; the catalog check is no longer described as something only
  this package has.

## 0.6.1 — 2026-12-14

### Documentation

- `SECURITY.md`: how to report a vulnerability privately (a GitHub private security advisory), what to
  expect and which versions get fixes; both READMEs link it.
- The startup check with a replica (`canonicalFrom`) is `examples/startup.ts`, type-checked and quoted
  in both READMEs; in README.ru.md it was a block that nothing compiled.
- The README examples check (`scripts/check-readme-examples.cjs`, part of `pnpm typecheck`) refuses a
  TypeScript or JavaScript block without an `<!-- example: examples/<file> -->` marker; it used to skip
  such blocks, so they were checked by nobody.

## 0.6.0 — 2026-12-08

### Added
- **The `project-scope` CLI** (`npx @hoshinotatsuya/project-scope check --config scope.json`): the startup check
  for CI, deploy steps and Kubernetes jobs on any stack (Prisma, Kysely, Python, Go), as the role of the
  connection. The scope comes from a versioned `scope.json` (unknown keys, another `version`, an empty table list,
  a UTF-16 file are refused) or from flags, never both. The connection comes from the environment only
  (`DATABASE_URL`, `--url-env NAME`, `--pg-env`): an unset or empty variable, a URL without the `postgres://`
  scheme and a connection string on the command line are refused without echoing them. Exit codes: 0 ready,
  10 findings, 11 could not determine, 3 cannot connect, 8 interrupted, 2 wrong call, 1 internal error. Output:
  text, `--format json` / `--json-file` (`schemaVersion: 1`, JSON Schema shipped as
  `@hoshinotatsuya/project-scope/schema/report.v1.json`), `--format sarif` / `--sarif-file` (SARIF 2.1.0: every
  finding code is a rule; the location is the line of `scope.json` the database fails to satisfy; "could not
  determine" is an error-level result, not a clean scan). No output carries the password in any form: one scrubber
  covers stdout, stderr, report files and `--debug` stacks. Connecting is retried only for transient causes; a
  wrong password, a missing database and TLS errors stop at once with the cause in `error.reason`.
  `project-scope policies` prints the migration SQL of the scope without a database.
- **`checkScopeCatalog(session, scope, { timeoutMs?, referenceSession?, signal? })`**, new entry
  `@hoshinotatsuya/project-scope/check` (it loads no package): the same check over one session of any driver
  (`query(text, values) → { rows }`; a node-postgres client fits as is). Values are text only and every fact query
  returns one JSON text column, so the answer does not depend on the driver's type parsing (a spec runs it with raw
  text parsers for every type). It verifies that it got one session outside a transaction (the backend pid at the
  start and at the end, `now()` of two statements) and answers `undetermined` otherwise, without touching the
  caller's transaction. Findings are returned (`problems`, `checkedAs`, `serverVersionNum`, `sessionUnusable`).
- `readScopeConfig(text)` and `scopeConfig(scope)` (the `scope.json` format, `ScopeConfigError`),
  `SCOPE_PROBLEM_TEXT` (one line per finding code), `EXIT_CODE`; exported from `/check` and the root entry.
- Specs that spawn the built bin against PostgreSQL: a fixed schema passes with exit 0; a broken one yields every
  catalog finding class with its rule id on the line of its table; superuser, `BYPASSRLS`, the maintenance role,
  no `TEMP` privilege and a 1 ms ceiling; every usage refusal; connect failures (wrong password, missing database,
  closed port, unresolvable host, a server that never answers, TLS); SIGTERM while connecting and in the middle of
  the check. Every run is searched for the password (with reserved URL characters) in stdout, stderr and the
  report files. The reports are validated against the shipped JSON Schema (ajv).
- The consumer matrix installs the package next to `pg` only (no drizzle-orm, no pg-runtime): `/check` and the bin
  load, the bin runs from a directory without `package.json`, and the root entry names its missing peer.
- `examples/ci/github-actions-rls-check.yml`: a pull-request job that checks isolation as the application role and
  uploads the SARIF to GitHub code scanning; `examples/check-any-driver.ts`.

### Changed
- `assertScopeReady` keeps its signature and behaviour and is now the pool front door of the same implementation
  as `checkScopeCatalog` (the full suite, the hot standby and the PgBouncer runs pass unchanged; a spec asserts
  both answer the same problem list on the fixture databases). It also reports `undetermined` when the pool hands
  it a connection inside a transaction, instead of judging transaction settings as session ones.
- `drizzle-orm` and `@hoshinotatsuya/pg-runtime` are optional peers: the root entry, `/drizzle` and `/gate` need
  them, `/check` and the CLI do not, so `npx` and a Prisma project install only `pg`. Trade-off: a package manager
  no longer warns when a drizzle project forgets pg-runtime; importing the root entry without it fails at load and
  names it.
- `pnpm test` builds the package first (the CLI specs run the built bin and fail when it is missing or older than
  the sources).

### Fixed (an adversarial review of the CLI before release; each has a spec that spawns the built bin)
- A password with an unencoded `/`, `?` or `#` before the `@` (`postgres://app:5544/xy@db/app`) parsed as host
  `app`, port `5544`, database `xy@db/app` and was printed whole in stderr, JSON, SARIF and `--json-file`: the
  scrubber looked for the password only up to the first `/`. Such a URL is now exit 2 before connecting, and the
  scrubber takes the part after every `@` as a candidate.
- `--json-file` naming an existing directory gave two JSON documents on stdout and exit 1 (the rename failed after
  the verdict and the failure path printed again). The directory is exit 2 before connecting, the same file for
  `--json-file` and `--sarif-file` is exit 2 with that reason, a rename that fails at the end leaves the verdict and
  its exit code with an error line on stderr, and a run prints exactly one document.
- Without the `pg` package the bin crashed with a Node stack (exit 1), even for `policies`. `pg` is now loaded only
  to connect: `check` is exit 2 naming the package, `policies` runs.
- A key given twice in `scope.json` was accepted and the last one won (two `"tables"`): refused (exit 2).
- A `user:password@host` argument with `/` or `\` in the password was not recognised as a connection string.
- JSON documents and JSON log lines are scrubbed before they are serialised, and the scrubber knows the JSON-escaped
  and the half-decoded (`decodeURI`) forms of the password.
- The part of `src/cli-kit` that handles secrets, connection strings and report files is now identical to the other
  CLI package's copy (`src/cli-kit/shared-files.txt`); `scripts/check-cli-kit-copy.sh` compares only those files,
  and the CI job is green when they match (it compared the whole folder, which was never meant to be equal).

### Added (with the review)
- `check` warns when the checked role owns a scope table or is a member of its owner (`session-owns-table`): with
  FORCE the policies apply to it, but one statement of that role switches them off. A warning is a stdout line, a
  `warnings` entry in the JSON report (`summary.warnings`) and a SARIF result with `level: "warning"`; the exit code
  stays 0 unless `--fail-on-warnings`.
- The README names the limit that tables without the scope column are not judged (a trigger copying scope rows into
  one is not seen).

### Migration notes
- Nothing to change for existing users. To run the check from CI instead of (or next to) the startup call, write
  `scope.json` from `scopeConfig(scope)` and keep it honest with
  `expect(readScopeConfig(readFileSync('scope.json', 'utf8'))).toEqual(scope)` in your suite.

## 0.5.1 — 2026-12-08

### Changed
- PostgreSQL 19 is supported: the full suite (both drizzle-orm lines), the hot standby run, the PgBouncer 1.26.1
  run and the five `repro/` scripts pass on 19.0. CI adds the minor 19.0 to the suite and to the replica and
  PgBouncer jobs. Documentation only, no code change.

## 0.5.0 — 2026-12-08

### Breaking
- The migration gate (`migrationScopeViolations`, `evaluateScopeCoverage`, `scopeCoverageGate`) flags a data change
  of a forced scope table: an `UPDATE`, `DELETE` or `MERGE` on it, or an `INSERT` that reads it, in a migration after
  the table got ENABLE and FORCE ROW LEVEL SECURITY. Run by the table owner or any other role subject to the
  policies, without a scope context, such a statement changes or reads zero rows and reports no error. A new
  allowance, `dataMigrations: { <migration file name>: <reason> }` (a reason of at least 20 visible characters; an
  entry that was not needed is a violation), accepts a file that runs under a role with `BYPASSRLS` or sets the
  context of each scope. An `INSERT` that only writes the scope table is not flagged: without a context it is
  refused loudly (`42501`).

### Changed
- Peer `@hoshinotatsuya/pg-runtime` also accepts ^0.13.0 (tested on 0.13.0, now the devDependency).

### Added
- `bench/session-probe-parts.cjs`: the cost of pg-runtime's session probe (sent with BEGIN and COMMIT in pooler
  mode), column by column, timed by a loop on the server.
- `bench/withscope-pooler-throughput.cjs`: a variant with `{ transactionPooler: true, sessionStateCheck: false }`.
- Specs: `transactionPooler` with `sessionStateCheck: false` keeps the scope transaction-local and the text filter,
  and no longer reports session state changed past the filter; a per-user `AS RESTRICTIVE` policy on top of the
  scope policy passes `assertScopeReady` and narrows the scope's rows.

### Changed
- `bench/policy-cost.cjs` measures each query with a loop on the server (`EXECUTE … USING`, no EXPLAIN, no
  network) next to `EXPLAIN (ANALYZE, TIMING OFF)` and `EXPLAIN (ANALYZE)`: with its default `TIMING ON`, EXPLAIN
  ANALYZE reads the clock twice per row in every plan node, so the policy's extra Result node over 1000 rows looked
  several times more expensive than it is.
- `repro/01-owner-without-force.mjs` prints the full text of the refusal, not only the codes.
- `scripts/with-postgres.sh`, `with-pgbouncer.sh` and `with-replica.sh` default to pinned images
  (`postgres:17.12-alpine`, PgBouncer 1.26.1 by digest), as `repro/run.sh` does; CI runs pinned minors (15.20,
  16.16, 17.12, 18.7), and the replica suite on PostgreSQL 15 as well.

### Documentation
- README and README.ru: Cost with the new policy and probe numbers and the pooler mode without the probe; per-user
  rules as RESTRICTIVE policies; FORCE and data migrations (limits, gate, Adopting existing tables, which also says
  to run the startup check in CI against a copy of the production schema first); pgTAP, pgsql-test and splinter in
  "Why not X?".

## 0.4.4 — 2026-12-07

### Changed
- Peer `@hoshinotatsuya/pg-runtime` also accepts ^0.12.0 (tested on 0.12.0).

## 0.4.3 — 2026-12-07

No change to the package code: repro scripts, benchmarks and documentation.

### Changed
- `repro/04-session-set-under-pgbouncer.mjs` runs `assertScopeReady` the way an application does, at startup
  before any request (it answers `ready`: the check reads the catalog and the connection, not code that sends a
  session `SET`), and again once the session value sits on the server connection (`context-outside-transaction`).
  The README no longer says the startup check refuses all five pitfalls: it refuses 1, 2, 3 and 5; for pitfall 4
  the guard is `withScope`, for the work inside it.
- `repro/02-superuser-suite.mjs` shows that the three tests with `WHERE` stay green under the application role on a
  table without RLS, and adds a fourth test (tenant B's query without `WHERE` must read only `b.1`): green with the
  policy, red without RLS.
- `repro/05-view-and-foreign-key.mjs` adds a control: the same plain view owned by a role without superuser rights
  or `BYPASSRLS` filters, and shows every row again after `ALTER VIEW … OWNER TO postgres`; the pitfall is titled
  "a view owned by a superuser and a foreign key go around RLS".
- `repro/run.sh` pins its images: `postgres:17.12-alpine` and PgBouncer 1.26.1 by digest (they were
  `postgres:17-alpine` and `edoburu/pgbouncer:latest`).
- `bench/withscope-cost.cjs` counts round trips (in pooler mode 6 round trips carry 8 statements), interleaves the
  variants and prints the load average; `bench/policy-cost.cjs` measures two copies of the table (without RLS and
  with the policy), runs `VACUUM (ANALYZE)` before the first query, filters by `$1` as application code does, and
  interleaves the variants.

### Added
- `bench/withscope-pooler-throughput.cjs`: transactions per second through PgBouncer in transaction mode (8 server
  connections, 16 and 64 clients) for a transaction by hand, `withScope` with `transactionPooler: true`, and a bare
  `pg` transaction without and with pg-runtime's session probe. `scripts/with-pgbouncer.sh` takes
  `PG_POOLER_POOL_SIZE`.

### Documentation
- README and README.ru: Cost with three runs per number on PostgreSQL 15.20 and the load average (by hand /
  `withScope` / pooler mode: medians 0.80–1.03 / 1.38–1.77 / 2.27–3.02 ms; through PgBouncer the pooler mode
  commits about 2.7 times fewer transactions per second, most of it the session probe); limits: not a defence
  against SQL injection (any statement can `set_config` another scope), the startup check is a point-in-time
  check (run it after every migration), planner estimates and shared sequences as channels, PgBouncer's
  `server_reset_query_always`, PostgreSQL 19 not tested yet, current minors fix RLS-related vulnerabilities.

## 0.4.2 — 2026-12-07

### Changed
- The `@hoshinotatsuya/pg-runtime` peer range adds `^0.11.0`; the devDependency is 0.11.0. The package code is
  unchanged: nothing in it unwrapped drizzle's `DrizzleQueryError`. What 0.11.0 changes for a caller of `withScope`
  and `withCrossScope`: a pg-runtime refusal of a statement sent through `tx` (`PoolerIncompatibleError` under
  `transactionPooler`) now arrives as itself, with drizzle's error in its `queryError`; with pg-runtime up to 0.10 it
  arrives as the `cause` of `DrizzleQueryError`. A statement sent through `client` arrives as itself on every
  version, as before. A new spec in `isolation.db.spec.ts` checks the top-level and the nested (savepoint) case on
  both drizzle-orm lines.
- The consumer matrix (`pnpm test:consumers`) installs pg-runtime 0.11.0 by default and adds cases with 0.10.0
  (drizzle-orm 0.45 and 1.0) and 0.9.1 (drizzle-orm 0.45); each case checks that the pg-runtime version it names is
  the one installed.

### Added
- `bench/withscope-cost.cjs`: the statements a `withScope` transaction sends and its time against a transaction
  written by hand (4 / 7 / 6 statements; medians over 2,000 runs after 200 warm-up runs, one connection).

### Documentation
- README and README.ru: a Cost section with the numbers of 2026-12-07 (Apple M4, PostgreSQL 17.11 in Docker):
  transaction medians 0.723 / 1.237 / 2.702 ms (by hand / `withScope` / `withScope` with `transactionPooler`), the
  policy cost from `bench/policy-cost.cjs` (0.115 / 0.097 / 0.146 / 0.091 / 0.093 ms medians); the earlier
  "policy plus filter costs about 0.04 ms" is 0.031 ms in that run, and the Russian "one query more" was wrong
  (three more statements, two in pooler mode). The peer range and how pg-runtime's errors reach the caller.

## 0.4.1 — 2026-12-07

### Documentation
- repro/ folder, one script per RLS pitfall with BEFORE and AFTER, and a "Reproduce it yourself" link in both READMEs; drizzle-orm 1.0.0-rc.6 cases in the consumer matrix.

## 0.4.0 — 2026-11-29

- **Breaking for anyone matching message text:** all error messages (`ScopeNotReadyError`,
  `ScopeConflictError`, `CrossScopeRefusedError`, `defineProjectScope`, `scopePolicySql`,
  `readMigrationFiles`), problem details of `assertScopeReady`, gate violation texts, jest test
  titles registered by `scopeCoverageGate`, log lines of the scripts, code comments and test names
  are now in English. Problem codes (`SCOPE_PROBLEM`) and error classes are unchanged — match on
  them instead of text.
- **drizzle-orm 1.0 support** next to 0.45: the peer range is `>=0.45.2 <0.46 || >=1.0.0-rc.6 <2`, and the
  `@hoshinotatsuya/pg-runtime` peer range adds `^0.10.0` (its release with drizzle-orm 1.0 and English messages;
  the devDependency is 0.10.0). Where the lines differ:
  - the schema gate takes a column's SQL name from the line: 0.45 converts a column without an explicit name by
    the database `casing` (as before), 1.0 has no database casing and names the column in the table definition
    (`snakeCase.table`), so the gate reads `column.name`, does not report that field as ambiguous, and refuses a
    `casing` option with an explanation; `sql` text in a view is read in both chunk forms;
  - `readMigrationFiles` orders drizzle-kit 1.0 migration folders (`<time>_<name>/migration.sql`) with
    `localeCompare` of the folder names, as drizzle-orm 1.0's migrator does (it used to be a code-unit sort, which
    differed for folders with the same time, e.g. `…_a` and `…_B`).
- `pnpm test` runs the suite twice, one run after the other, each through jest-groups: against drizzle-orm 0.45.2
  and against 1.0.0-rc.6 (workspace package `test-deps/drizzle-1`, `jest.drizzle-1.config.js`); a spec in each run
  proves the loaded line, including inside pg-runtime. 0.45-only specs are `*.drizzle-045.*`, 1.0-only specs live in
  `test-deps/drizzle-1/specs` (the real 1.0 migrator, its migration reader, the 1.0 casing). `pnpm typecheck` also
  compiles sources, specs and examples against 1.0 and the published declarations against both lines
  (`scripts/check-public-types.sh`).
- Specs, examples and the README build the database with `drizzle({ client: pool })`: in drizzle-orm 1.0
  `drizzle(pool)` builds a separate pool from default settings.
- README: a first screen (the problem in one sentence, install, a 15-line example from `examples/first-screen.ts`,
  "Why not X?", the RLS pitfalls checked at startup with the specs that prove them, "What it does", contents) and a
  requirements table for both drizzle-orm lines; the reference material is kept below.

### Migration

- On drizzle-orm 1.0, build the database with `drizzle({ client: pool })` and do not pass `casing` to the gate.
- Replace matches on Russian message fragments with the English text, or match on error classes and
  `SCOPE_PROBLEM` codes.

## 0.3.2 — 2026-11-21

First public release as `@hoshinotatsuya/project-scope`, MIT; documentation in English and Russian; no
functional changes.

- README examples live in `examples/` and are type-checked against the sources (`pnpm typecheck`); the quick
  start was run against PostgreSQL 17.
- Test fixtures use neutral table names (`documents`); CI moved to GitHub Actions; development dependencies
  bumped (arch-gates 0.12.2, jest-groups 0.7.2, fault-kit 0.3.1).

## 0.3.1 — 2026-11-21

### Fixed

- `assertScopeReady` no longer crashes the process when the server drops a checked-out probe connection
  (`pg_terminate_backend`, `idle_session_timeout`, restart): pg-pool keeps no `'error'` handler on a checked-out
  client, so the drop used to be an unhandled `'error'`. Now it is `undetermined` in `ScopeNotReadyError`, and the
  broken connection is destroyed instead of being returned to the pool.

### Changed

- Peer `pg-runtime` accepts `^0.9.0`. No migration needed.

## 0.3.0 — 2026-11-17

Fixes from an external review. The gates are stricter — a project with violations not seen before gets a red
gate (which is the point); the API is extended without breaking.

### Fixed

- A nested `withScope` (savepoint) validates `localSettings` itself (role change and scope settings are refused).
- Migration gate: `BEGIN ATOMIC … END` bodies are no longer split by `;`; partitions survive `RENAME`/`SET SCHEMA`,
  `DETACH PARTITION` is read, `DROP TABLE` of a parent drops its partitions; a view renamed through
  `ALTER TABLE … RENAME` is judged under its new name.
- Schema gate: views are judged by their query (aggregates without the scope column, subqueries, views over views,
  `sql` templates); `notScoped` with a short reason or an unused entry is a violation also on a direct call
  (`MigrationScopeReport.usedNotScoped`).
- Reason lengths count visible characters (zero-width spaces, BOM, fillers and repeated spaces do not count).
- A drizzle journal with a BOM or invalid JSON is a gate failure with a reason.

### Changed

- Peer `pg-runtime`: `^0.7.1 || ^0.8.0`.

### Migration

Drizzle views aggregating a scope table need `.with({ securityInvoker: true })` or a `notScoped` entry; extend
reasons shorter than the threshold in visible characters; remove unused `notScoped` entries; list detached
partitions in the scope or in `notScoped`.

## 0.2.1 — 2026-11-17

### Changed

- Requires `pg-runtime` ≥ 0.7.1: session values of the scope setting and the cross-scope reason are reset at the
  end of the work by pg-runtime (`resetAppSettings`) to the session default, instead of a query that bypassed the
  pg-runtime connection wrapper.

### Migration

Upgrade `pg-runtime` to 0.7.1.

## 0.2.0 — 2026-11-16

Breaking changes.

### Changed

- Requires `pg-runtime` ≥ 0.7.0: the connection cleanup after a scope transaction returns it to its post-connect
  state (`search_path`, `TimeZone`, `application_name`, role and `LISTEN` from `pool.on('connect')` survive);
  custom `app.*` settings set with `SET` on connect are still cleared. The old cleanup: `sessionBaseline:
  'defaults'`.
- The maintenance policy is `NULLIF(current_setting('<setting>', true), '') IS NULL` instead of `true`: the
  maintenance role sees all rows only without a scope context.
- `scopePolicySql` revokes TRUNCATE; `assertScopeReady` reports `truncate-privilege`.
- `assertScopeReady` judges the catalog, not the list (new codes `inheritance-ancestor`, `unlisted-table`,
  `materialized-view`, `view-not-invoker`, `rewrite-rule`, `foreign-key-across-scopes`, `truncate-privilege`,
  `nondeterministic-collation`, `security-definer`, `routine-sets-scope`, `leakproof-function`, `user-mapping`);
  options `timeoutMs` and `canonicalFrom`; `SCOPE_COLUMN_TYPE.varchar`; identifiers in any case.
- `scopeCoverageGate` moved to the `/gate/jest` entry; `/gate` no longer loads `@jest/globals`.
- Stricter gate (foreign permissive policies, non-invoker and materialized views, rules, cross-scope foreign keys,
  `SELECT … INTO`, role grants, `BYPASSRLS`, `SECURITY DEFINER`, `ROLLBACK`, `standard_conforming_strings`,
  `UESCAPE`, …); migration order follows the tool (`migrationLayout`, `MIGRATION_LAYOUT`, `readMigrationFiles(dir,
  layout?)`), verified against golang-migrate 4.18.3, dbmate 2.38.1 and Flyway 11.20.3.
- `withScope`/`withCrossScope`: changing the context or the reason inside the work is `ScopeConflictError` with
  rollback; deferred queries after the work are refused; `resetSession: false` is refused; scope values never
  appear in error messages; stricter scope id validation.
- Types: `ProjectScope<C>` carries the column type, `withScope` accepts `ScopeId<C>`; `ScopeReadyOptions` and
  `ScopeId` exported.

### Migration

- Recreate the maintenance policies from `scopePolicySql(scope, { tables })` (or `scopePgPolicies`).
- `REVOKE TRUNCATE ON <scope tables> FROM PUBLIC, <owner>, <roles with GRANT ALL>;`.
- List tables with the scope column outside the list, rename the column or revoke access.
- Import `scopeCoverageGate` from `@hoshinotatsuya/project-scope/gate/jest`.
- `SECURITY DEFINER` functions over scope data: owner without RLS bypass, or `REVOKE EXECUTE … FROM PUBLIC`; drop
  LEAKPROOF; keep user mappings only for the maintenance role.
- dbmate directories with numbers of different length: rename with leading zeros; a drizzle journal with a
  decreasing `when`: fix it.

## 0.1.0 — 2026-11-15

First version: `defineProjectScope`, `scopePolicySql`, `scopePredicateSql`, `withScope`, `withCrossScope`,
`assertScopeReady` (`SCOPE_PROBLEM`, `ScopeNotReadyError`), `ScopeConflictError`, `CrossScopeRefusedError`;
entry `/drizzle` — `scopePgPolicies`; entry `/gate` — `scopeCoverageGate`, `evaluateScopeCoverage`,
`schemaScopeViolations`, `migrationScopeViolations`, `readMigrationFiles`.
