/** The `--help` texts; the README blocks are compared with them by a spec. */
export const PROJECT_SCOPE_HELP = Object.freeze({
  main: `Usage: project-scope <command> [options]

Commands:
  check      check the live database: RLS, FORCE, policies, roles, views, foreign keys, functions
             with owner rights for the scope, as seen by the role of the connection
  policies   print the SQL that enables the scope's policies (no database)

Run project-scope <command> --help for the options of a command.
  --version  print the version
`,
  check: `Usage: project-scope check [scope] [options]

Scope (one of):
  --config FILE              scope.json: {"version":1,"setting","column","columnType","tables",
                             "maintenanceRole"?}
  --setting NAME --column NAME --column-type TYPE --table NAME [--table NAME ...]
                             [--maintenance-role NAME]

Connection (from the environment only, never an argument):
  --url-env NAME             env var with the URL of the APPLICATION role (default: DATABASE_URL)
  --pg-env                   use PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE instead
  --reference-url-env NAME   a primary of the same database, when checking a hot standby
  --connect-timeout-ms N     connect deadline with retries (default: 60000)

Check and output:
  --timeout-ms N             ceiling of the check (default: 30000)
  --format text|json|sarif   result on stdout (default: text); --json is --format json
  --json-file PATH           also write the JSON report
  --sarif-file PATH          also write SARIF 2.1.0
  --source-root DIR          base of SARIF paths (default: current directory; the repository root in CI)
  --log-format text|json     diagnostics on stderr (default: text)
  --debug                    stack traces in errors
  --fail-on-warnings         a warning (the checked role owns a scope table) is a finding: exit 10

Exit codes: 0 ready, 10 not ready, 11 could not determine, 3 cannot connect,
            8 interrupted, 2 usage (also a missing pg package), 1 internal error
`,
  policies: `Usage: project-scope policies [scope] [options]

Prints the migration SQL that enables the scope's policies for every scope table: ENABLE and FORCE ROW
LEVEL SECURITY, the policies, and REVOKE TRUNCATE from PUBLIC and the current user. No database is contacted.

Scope (one of):
  --config FILE              scope.json
  --setting NAME --column NAME --column-type TYPE --table NAME [--table NAME ...]
                             [--maintenance-role NAME]

  --only-table NAME          print only these tables (repeatable; partitions allowed)
  --maintenance-only         print only the policy of the cross-scope access role, for tables already protected

Exit codes: 0 printed, 2 usage, 1 internal error
`,
});
