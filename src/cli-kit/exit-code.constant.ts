/**
 * The exit codes of the family's command-line tools: one table, each tool uses a subset. 1 is never
 * "findings": Node itself exits with 1 on an uncaught exception, and a gate whose findings code is the
 * crash code cannot tell "found problems" from "the checker broke".
 */
export const EXIT_CODE = Object.freeze({
  /** Done: ready, applied, nothing pending, no drift. */
  ok: 0,
  /** An unexpected failure (a bug); also Node's own code for an uncaught exception. */
  internal: 1,
  /** A wrong call: flags, configuration, environment, Node version, an unwritable report path. Nothing was contacted. */
  usage: 2,
  /** Could not connect (or the connection was lost before any change). */
  connect: 3,
  /** A lock was not obtained within the wait ceiling. */
  lockWait: 4,
  /** Refused before any change. */
  refused: 5,
  /** Failed during the work; the state is known and reported. */
  failed: 6,
  /** The outcome is unknown (the connection was lost while a step ran). */
  unknown: 7,
  /** Stopped by SIGINT/SIGTERM; the state is known and reported. */
  interrupted: 8,
  /** The check found problems. */
  findings: 10,
  /** The check could not determine the answer: a failure, not a pass. */
  undetermined: 11,
} as const);
