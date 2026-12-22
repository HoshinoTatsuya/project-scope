/** A shared table whose change, made by the session role, cascades into a scope table through one or more keys. */
export interface SharedCascadeFacts {
  /** The key on the scope table by which the chain enters it. */
  name: string;
  /** The scope table. */
  child: string;
  /** The shared table that the session role can change. */
  parent: string;
  /** The tables from `parent` to `child`: `regions → plans → docs`. */
  chain: string;
  /** What the session role does to `parent`: `DELETE`, `UPDATE`. */
  actions: string[];
}
