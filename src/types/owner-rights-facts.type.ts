import type { DefinerCause } from './definer-cause.type';

/** A routine or a user mapping through which the session gets out from under the scope policies. */
export interface OwnerRightsFacts {
  /** `routine` is a function or a procedure (`regprocedure`), `mapping` is a user mapping. */
  readonly kind: 'routine' | 'mapping';
  /** The function signature or the foreign server name. */
  readonly name: string;
  /** The function owner or the mapping role (`PUBLIC`). */
  readonly owner: string;
  /** How the session reaches it: `execute`, `trigger`, `event-trigger`. */
  readonly paths: readonly string[];
  /** SECURITY DEFINER that leads past the scope policies: how exactly; null means it does not. */
  readonly definer: DefinerCause | null;
  /** A trigger function that a foreign key action runs as the table owner, and that leads past the policies. */
  readonly cascade: { readonly cause: DefinerCause; readonly chain: string } | null;
  /** The definition sets the scope or reason parameter (`proconfig`). */
  readonly sets_scope: boolean;
  readonly leakproof: boolean;
}
