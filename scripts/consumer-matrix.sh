#!/usr/bin/env bash
# The consumer matrix: the built package (npm pack) is installed into throwaway
# projects with different module settings. In each one the `scopePgPolicies` policies
# are passed to the consumer's OWN drizzle `pgTable`, and `withScope` receives
# its database and gives the work a transaction in which `tx.select().from(table)`
# compiles (the transaction type comes from the consumer's database, not from the drizzle class of
# the package declarations: two declaration files of one installation would give TS2345 under
# ts-jest with a green tsc). The coverage gate recognises the consumer's drizzle table.
#
# The `*-drizzle1` cases install drizzle-orm 1.0 (an RC, ES modules only) instead of 0.45: the consumer's own
# drizzle 1.0 types must reach withScope and scopePgPolicies, a CommonJS project loads drizzle through Node 24
# `require(esm)`, and the consumer's ts-jest needs drizzle's files transpiled to CommonJS (jest's CommonJS
# runtime cannot load ES modules; the same transform as jest.drizzle-1.config.js of this repository).
#
# Run: scripts/consumer-matrix.sh. The directories come from mkdtemp and are removed at the end.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/project-scope-consumers-XXXXXX")"
cleanup() {
  case "${WORK}" in
    "${TMPDIR:-/tmp}"/project-scope-consumers-*) rm -rf "${WORK}" ;;
  esac
}
trap cleanup EXIT

(cd "${ROOT}" && pnpm build >/dev/null && npm pack --silent --pack-destination "${WORK}" >/dev/null)
TARBALL="$(ls "${WORK}"/hoshinotatsuya-project-scope-*.tgz)"

CONSUMER_TS="import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { pgTable, serial, uuid } from 'drizzle-orm/pg-core';
import type { Pool } from 'pg';
import {
  assertScopeReady, defineProjectScope, SCOPE_COLUMN_TYPE, SCOPE_PROBLEM, ScopeNotReadyError, scopePolicySql,
  withCrossScope, withScope,
} from '@hoshinotatsuya/project-scope';
import { checkScopeCatalog, readScopeConfig, type ScopeCatalogSession } from '@hoshinotatsuya/project-scope/check';
import { scopePgPolicies } from '@hoshinotatsuya/project-scope/drizzle';
import { evaluateScopeCoverage } from '@hoshinotatsuya/project-scope/gate';
import type { scopeCoverageGate } from '@hoshinotatsuya/project-scope/gate/jest';

// skipLibCheck hides errors in the package declarations, and an unresolved import in them
// silently becomes any. The assertion below does not compile if the export became any.
type IsAny<T> = 0 extends 1 & T ? true : false;
type NotAny<T> = IsAny<T> extends true ? never : true;
export const typed: [
  NotAny<typeof withScope>, NotAny<typeof withCrossScope>, NotAny<typeof assertScopeReady>,
  NotAny<typeof scopePgPolicies>, NotAny<typeof evaluateScopeCoverage>, NotAny<typeof ScopeNotReadyError>,
  NotAny<ReturnType<typeof scopePgPolicies>[number]>, NotAny<typeof scopeCoverageGate>,
  NotAny<typeof checkScopeCatalog>, NotAny<typeof readScopeConfig>,
] = [true, true, true, true, true, true, true, true, true, true];
// A node-postgres pool client is a check session as it is (no adapter).
export const checkWithPg = async (pool: Pool) => {
  const client = await pool.connect();
  try {
    const session: ScopeCatalogSession = client;
    return await checkScopeCatalog(session, scope);
  } finally {
    client.release();
  }
};

export const scope = defineProjectScope({
  setting: 'app.project_id', column: 'project_id', columnType: SCOPE_COLUMN_TYPE.uuid, tables: ['items'],
  maintenanceRole: 'app_maintenance',
});
export const items = pgTable('items', { id: serial('id').primaryKey(), projectId: uuid('project_id').notNull() }, () =>
  scopePgPolicies(scope),
).enableRLS();
export const migration: string = scopePolicySql(scope);
export const problem: string = SCOPE_PROBLEM.superuser;
export const listItems = (db: NodePgDatabase & { \$client: Pool }, projectId: string) =>
  withScope(db, scope, projectId, (tx) => tx.select().from(items));
// The consumer's own database handle (drizzle 1.0 reads only the config form: drizzle({ client })).
export const listWithOwnDb = (pool: Pool, projectId: string) =>
  withScope(drizzle({ client: pool }), scope, projectId, (tx) => tx.select().from(items));
export const cleanup = (db: NodePgDatabase & { \$client: Pool }) =>
  withCrossScope(db, scope, { reason: 'cleanup of all projects' }, (tx) => tx.delete(items));
export const coverage = () => evaluateScopeCoverage({ scope, schema: { items }, migrations: [] });
"

SPEC_TS="import { scopeCoverageGate } from '@hoshinotatsuya/project-scope/gate/jest';
import { coverage } from './consumer';

it('the consumer drizzle table is recognised by the package gate', () => {
  expect(coverage().scopedInSchema).toEqual(['items']);
});

it('the gate harness for jest loads in the consumer jest', () => {
  expect(typeof scopeCoverageGate).toBe('function');
});
"

failures=0
run_case() {
  local label="$1" module="$2" resolution="$3" type="$4" jest="$5" runtime="${6:-0.14.1}" drizzle="${7:-0.45.2}"
  local dir="${WORK}/${label}"
  mkdir -p "${dir}/src"
  cat >"${dir}/package.json" <<JSON
{
  "name": "consumer-${label}",
  "private": true,
  "type": "${type}",
  "dependencies": {
    "@hoshinotatsuya/project-scope": "file:${TARBALL}",
    "@hoshinotatsuya/pg-runtime": "${runtime}",
    "drizzle-orm": "${drizzle}",
    "pg": "8.21.0"
  },
  "devDependencies": {
    "@jest/globals": "30.4.1",
    "@types/jest": "30.0.0",
    "@types/node": "24.0.15",
    "@types/pg": "8.23.1",
    "jest": "30.4.2",
    "ts-jest": "29.4.11",
    "typescript": "6.0.3"
  }
}
JSON
  local resolution_line=""
  if [[ -n "${resolution}" ]]; then
    resolution_line="\"moduleResolution\": \"${resolution}\","
  fi
  cat >"${dir}/tsconfig.json" <<JSON
{
  "compilerOptions": {
    "module": "${module}",
    ${resolution_line}
    "target": "ES2024",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "types": ["jest", "node"],
    "noEmit": true
  },
  "include": ["src"]
}
JSON
  printf '%s' "${CONSUMER_TS}" >"${dir}/src/consumer.ts"
  # ESM with nodenext requires an extension in a relative import; the CJS jest runner does not.
  if [[ "${type}" == "module" && "${resolution}" == "nodenext" ]]; then
    printf '%s' "${SPEC_TS}" | sed "s#'./consumer'#'./consumer.js'#" >"${dir}/src/consumer.spec.ts"
  else
    printf '%s' "${SPEC_TS}" >"${dir}/src/consumer.spec.ts"
  fi
  if [[ "${drizzle}" == 1.* ]]; then
    cat >"${dir}/jest.config.js" <<'JS'
// drizzle-orm 1.x ships only ES modules: its files (by their real path in the pnpm store) are
// transpiled to CommonJS without a type check; the rest of node_modules is not transformed.
const DRIZZLE_1_FILES = '/drizzle-orm@1\\.[^/]*/node_modules/drizzle-orm/';
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }],
    [`${DRIZZLE_1_FILES}.+\\.js$`]: [
      'ts-jest',
      { tsconfig: { allowJs: true, isolatedModules: true, module: 'commonjs', target: 'es2023', esModuleInterop: true } },
    ],
  },
  transformIgnorePatterns: [`^(?!.*${DRIZZLE_1_FILES}).*/node_modules/`],
  maxWorkers: 2,
};
JS
  else
    cat >"${dir}/jest.config.js" <<'JS'
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  maxWorkers: 2,
};
JS
  fi
  (cd "${dir}" && pnpm install --prefer-offline --silent >"${dir}/install.log" 2>&1) || {
    echo "${label}: install failed"; tail -5 "${dir}/install.log"; failures=$((failures + 1)); return
  }
  # The case checks the drizzle line and the pg-runtime version it names: a case that silently got another
  # version proves nothing.
  local installed
  installed="$(cd "${dir}" && node -p 'require("./node_modules/drizzle-orm/package.json").version')"
  if [[ "${installed}" != "${drizzle}" ]]; then
    echo "${label}: drizzle-orm ${installed} is installed, ${drizzle} expected"; failures=$((failures + 1)); return
  fi
  installed="$(cd "${dir}" && node -p 'require("./node_modules/@hoshinotatsuya/pg-runtime/package.json").version')"
  if [[ "${installed}" != "${runtime}" ]]; then
    echo "${label}: pg-runtime ${installed} is installed, ${runtime} expected"; failures=$((failures + 1)); return
  fi
  if (cd "${dir}" && node_modules/.bin/tsc -p tsconfig.json >"${dir}/tsc.log" 2>&1); then
    echo "${label}: tsc is green"
  else
    echo "${label}: tsc is RED"; head -5 "${dir}/tsc.log"; failures=$((failures + 1))
  fi
  # The runtime of the same condition that the declarations choose: import for an ESM project, require for CJS.
  # The ./gate entry also loads outside jest (a service, a CLI, vitest); the harness for jest is ./gate/jest, its runtime
  # is checked by the consumer spec.
  local runtime='const o = require("@hoshinotatsuya/project-scope"); const d = require("@hoshinotatsuya/project-scope/drizzle"); const g = require("@hoshinotatsuya/project-scope/gate"); if (typeof o.withScope !== "function" || typeof d.scopePgPolicies !== "function" || typeof g.evaluateScopeCoverage !== "function") process.exit(1);'
  if [[ "${type}" == "module" ]]; then
    runtime='const o = await import("@hoshinotatsuya/project-scope"); const d = await import("@hoshinotatsuya/project-scope/drizzle"); const g = await import("@hoshinotatsuya/project-scope/gate"); if (typeof o.withScope !== "function" || typeof d.scopePgPolicies !== "function" || typeof g.evaluateScopeCoverage !== "function") process.exit(1);'
  fi
  if (cd "${dir}" && node --input-type="$([[ "${type}" == "module" ]] && echo module || echo commonjs)" -e "${runtime}" >"${dir}/runtime.log" 2>&1); then
    echo "${label}: entry runtime is green"
  else
    echo "${label}: entry runtime is RED"; head -5 "${dir}/runtime.log"; failures=$((failures + 1))
  fi
  if [[ "${jest}" == "jest" ]]; then
    if (cd "${dir}" && node_modules/.bin/jest --maxWorkers=2 >"${dir}/jest.log" 2>&1); then
      echo "${label}: ts-jest is green ($(grep -E '^Tests:' "${dir}/jest.log"))"
    else
      echo "${label}: ts-jest is RED"; grep -E 'TS[0-9]+|Tests:' "${dir}/jest.log" | head -5; failures=$((failures + 1))
    fi
  fi
}

run_case commonjs commonjs "" commonjs jest
run_case node16 node16 node16 commonjs jest
run_case nodenext nodenext nodenext commonjs jest
run_case bundler-esm esnext bundler module tsc-only
run_case nodenext-esm nodenext nodenext module tsc-only
run_case commonjs-drizzle1 commonjs "" commonjs jest 0.14.1 1.0.0-rc.6
run_case nodenext-drizzle1 nodenext nodenext commonjs jest 0.14.1 1.0.0-rc.6
run_case nodenext-esm-drizzle1 nodenext nodenext module tsc-only 0.14.1 1.0.0-rc.6
# The earlier published pg-runtime lines of the peer range: 0.13 on drizzle-orm 0.45, 0.11 on 1.0, 0.10 (its first release with drizzle-orm 1.0) on both
# drizzle lines, and 0.9 on drizzle-orm 0.45 (0.9 does not accept 1.0).
run_case commonjs-runtime013 commonjs "" commonjs jest 0.13.2
run_case commonjs-runtime011-drizzle1 commonjs "" commonjs jest 0.11.0 1.0.0-rc.6
run_case commonjs-runtime010 commonjs "" commonjs jest 0.10.0
run_case commonjs-runtime010-drizzle1 commonjs "" commonjs jest 0.10.0 1.0.0-rc.6
run_case commonjs-runtime091 commonjs "" commonjs jest 0.9.1
# A project WITHOUT drizzle-orm and pg-runtime (a Prisma, Kysely or non-Node project that only runs the check):
# only pg is installed next to the package. The /check entry and the bin must load; the root entry must fail
# loudly and name pg-runtime (the optional peer it needs). The bin also runs from a directory without
# package.json (as `npx` would run it from a Python or Go repository).
run_check_only_case() {
  local label="$1" module="$2" resolution="$3" type="$4"
  local dir="${WORK}/${label}"
  mkdir -p "${dir}/src" "${WORK}/${label}-elsewhere"
  cat >"${dir}/package.json" <<JSON
{
  "name": "consumer-${label}",
  "private": true,
  "type": "${type}",
  "dependencies": { "@hoshinotatsuya/project-scope": "file:${TARBALL}", "pg": "8.21.0" },
  "devDependencies": { "@types/node": "24.0.15", "@types/pg": "8.23.1", "typescript": "6.0.3" }
}
JSON
  cat >"${dir}/tsconfig.json" <<JSON
{
  "compilerOptions": {
    "module": "${module}", "moduleResolution": "${resolution}", "target": "ES2024", "strict": true,
    "skipLibCheck": true, "types": ["node"], "noEmit": true
  },
  "include": ["src"]
}
JSON
  cat >"${dir}/src/check.ts" <<'TS'
import { checkScopeCatalog, EXIT_CODE, readScopeConfig, type ScopeCatalogSession } from '@hoshinotatsuya/project-scope/check';
import pg from 'pg';

type IsAny<T> = 0 extends 1 & T ? true : false;
export const typed: IsAny<typeof checkScopeCatalog> extends true ? never : true = true;
export const run = async (text: string): Promise<number> => {
  const client = new pg.Client();
  await client.connect();
  try {
    const session: ScopeCatalogSession = client;
    const report = await checkScopeCatalog(session, readScopeConfig(text));
    return report.problems.length === 0 ? EXIT_CODE.ok : EXIT_CODE.findings;
  } finally {
    await client.end();
  }
};
TS
  (cd "${dir}" && pnpm install --prefer-offline --silent >"${dir}/install.log" 2>&1) || {
    echo "${label}: install failed"; tail -5 "${dir}/install.log"; failures=$((failures + 1)); return
  }
  for absent in drizzle-orm @hoshinotatsuya/pg-runtime; do
    if [[ -e "${dir}/node_modules/${absent}" ]]; then
      echo "${label}: ${absent} got installed, the case proves nothing"; failures=$((failures + 1)); return
    fi
  done
  if (cd "${dir}" && node_modules/.bin/tsc -p tsconfig.json >"${dir}/tsc.log" 2>&1); then
    echo "${label}: tsc is green"
  else
    echo "${label}: tsc is RED"; head -5 "${dir}/tsc.log"; failures=$((failures + 1))
  fi
  local load='const c = require("@hoshinotatsuya/project-scope/check"); if (typeof c.checkScopeCatalog !== "function") process.exit(1); try { require("@hoshinotatsuya/project-scope"); process.exit(3); } catch (e) { if (!String(e.message).includes("@hoshinotatsuya/pg-runtime")) process.exit(4); }'
  if (cd "${dir}" && node -e "${load}" >"${dir}/runtime.log" 2>&1); then
    echo "${label}: /check loads, the root entry names its missing peer"
  else
    echo "${label}: entry runtime is RED"; head -5 "${dir}/runtime.log"; failures=$((failures + 1))
  fi
  local bin="${dir}/node_modules/.bin/project-scope"
  local code=0
  printf '{"version":1,"setting":"app.tenant_id","column":"tenant_id","columnType":"uuid","tables":["invoices"]}\n' \
    >"${WORK}/${label}-elsewhere/scope.json"
  (cd "${WORK}/${label}-elsewhere" && "${bin}" policies --config scope.json >"${dir}/policies.log" 2>&1) || code=$?
  if [[ "${code}" -ne 0 ]] || ! grep -q 'FORCE ROW LEVEL SECURITY' "${dir}/policies.log"; then
    echo "${label}: the bin policies is RED (${code})"; head -5 "${dir}/policies.log"; failures=$((failures + 1)); return
  fi
  code=0
  (cd "${WORK}/${label}-elsewhere" && env -u DATABASE_URL "${bin}" check --config scope.json --format json >"${dir}/check.log" 2>/dev/null) || code=$?
  if [[ "${code}" -ne 2 ]] || ! grep -q '"outcome": "usage-error"' "${dir}/check.log"; then
    echo "${label}: the bin check without DATABASE_URL did not fail closed (${code})"; failures=$((failures + 1)); return
  fi
  echo "${label}: the bin runs from a directory without package.json (policies 0, check without DATABASE_URL 2)"
}

run_check_only_case check-only-commonjs nodenext nodenext commonjs
run_check_only_case check-only-esm nodenext nodenext module

# The earlier pg-runtime lines (0.7, 0.8) were not published on npmjs.com: their compatibility was checked
# before publication and is not repeated in the public CI — there is nothing to install.

if [[ "${failures}" -gt 0 ]]; then
  echo "consumer matrix: ${failures} red"
  exit 1
fi
echo "consumer matrix: all green"
