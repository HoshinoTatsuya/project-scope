/** Cross-scope access is not allowed: no role, no reason, or the session is not under the cross-scope access role. */
export class CrossScopeRefusedError extends Error {
  override readonly name = 'CrossScopeRefusedError';
}
