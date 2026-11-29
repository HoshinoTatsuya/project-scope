/**
 * A nested work asks for another scope (or cross-scope access) inside an already
 * open one: one transaction cannot carry two scopes, and silently choosing one
 * of the two means showing the nested work other scopes' rows or losing its write.
 */
export class ScopeConflictError extends Error {
  override readonly name = 'ScopeConflictError';
}
