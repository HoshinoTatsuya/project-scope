/**
 * A wrong call (exit code 2). The message is printed as is, so it never carries a value the user
 * typed unless that value is known to be harmless (a flag name, a number).
 */
export class CliUsageError extends Error {
  override readonly name = 'CliUsageError';
}
