/** A routine or a user mapping through which the session gets out from under the scope policies. */
export interface OwnerRightsFacts {
  /** `routine` is a function or a procedure (`regprocedure`), `mapping` is a user mapping. */
  kind: 'routine' | 'mapping';
  /** The function signature or the foreign server name. */
  name: string;
  /** The function owner or the mapping role (`PUBLIC`). */
  owner: string;
  /** How the session reaches it: `execute`, `trigger`, `event-trigger`. */
  paths: string[];
  /** SECURITY DEFINER, and the owner bypasses the scope policies. */
  definer: boolean;
  /** The definition sets the scope or reason parameter (`proconfig`). */
  sets_scope: boolean;
  leakproof: boolean;
}
