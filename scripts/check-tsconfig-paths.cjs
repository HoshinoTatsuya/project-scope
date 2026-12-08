#!/usr/bin/env node
// Every code entry point in package.json "exports" must be mapped in each tsconfig that type-checks the
// examples and specs against the sources ("paths"). A missing mapping passes locally, where dist/ is built and
// the package resolves to itself, and fails only on a fresh clone (CI). The list is READ from package.json, not
// repeated here, so a new entry point cannot be forgotten in this check either.
'use strict';
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const tsconfigs = process.argv.slice(2);
if (tsconfigs.length === 0) {
  console.error('usage: check-tsconfig-paths.cjs <tsconfig with paths>...');
  process.exit(2);
}
const entries = Object.keys(pkg.exports)
  .filter((key) => !key.endsWith('.json'))
  .map((key) => (key === '.' ? pkg.name : `${pkg.name}/${key.slice(2)}`));
if (entries.length < 2) {
  console.error(`check-tsconfig-paths: only ${entries.length} code entry points found in package.json exports`);
  process.exit(1);
}
let failed = false;
for (const file of tsconfigs) {
  const paths = JSON.parse(readFileSync(join(root, file), 'utf8')).compilerOptions?.paths ?? {};
  for (const entry of entries) {
    if (!(entry in paths)) {
      console.error(`check-tsconfig-paths: ${file} does not map ${entry}`);
      failed = true;
    }
  }
}
if (failed) {
  process.exit(1);
}
console.log(`check-tsconfig-paths: ${entries.length} entry points mapped in ${tsconfigs.length} tsconfig files`);
