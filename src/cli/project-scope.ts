#!/usr/bin/env node
import { nodeVersionProblem } from '../cli-kit/node-version-problem';

/**
 * The `project-scope` bin. The Node version gate runs before anything else is loaded (the gate module
 * has no imports), so an old Node gets exit code 2 and one line instead of a syntax error from a
 * dependency.
 */
const refusal = nodeVersionProblem('project-scope', process.versions.node);
if (refusal === null) {
  require('./project-scope-main');
} else {
  process.stderr.write(`${refusal}\n`);
  process.exitCode = 2;
}
