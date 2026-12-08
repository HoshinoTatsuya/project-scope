/** A scope file (`scope.json`) or the scope flags of the CLI cannot be used: the message names the key. */
export class ScopeConfigError extends Error {
  override readonly name = 'ScopeConfigError';
}
