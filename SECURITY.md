# Security policy

project-scope is a data isolation control, so a way around it is a vulnerability even when the
code does what the README says: rows of one scope read or written from another, a scope context
that outlives its transaction, a readiness check or the coverage gate that passes on a database or
schema that does not isolate the scope, or a value or name that reaches SQL as text.

## Reporting

Please report vulnerabilities privately through GitHub: the **Security** tab of this repository,
**Report a vulnerability** (a private security advisory). Do not open a public issue or pull request
for a way to reach rows of another scope.

A useful report says which version, which entry point (`withScope`, `assertScopeReady`, the CLI,
the coverage gate), the driver and Postgres version, the roles and policies, and the query that
gets through. A scenario in the style of `repro/` is the fastest way to show it.

## What to expect

- An acknowledgement within 7 days.
- A fix, or an explanation of why the behaviour is intended, within 30 days of the acknowledgement;
  a limit the README documents is not a vulnerability unless the report shows the documentation is
  wrong.
- A release with a CHANGELOG entry that credits the reporter, unless they ask not to be named, and a
  published advisory once the fixed version is on npm.

## Supported versions

Only the latest release on npm gets fixes. The package is pre-1.0, so a fix may come in a minor
version that changes the API; such a version has a **Migration** section in the CHANGELOG.
